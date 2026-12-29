import { useState, useRef } from 'react';
import { CanvasPopup } from './canvas-popup';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { dayOffset, localDay } from './canvas-days';
export type Filter = { from?: string; to?: string };
const firstOf = (v: string) => v.slice(0, 7) + '-01';
const shift = (v: string, n: number) => (n < 0 ? firstOf(dayOffset(firstOf(v), -1)) : firstOf(dayOffset(firstOf(v), 32)));
const monthLabel = (d: string) => d.slice(0, 4) + ' 年 ' + Number(d.slice(5, 7)) + ' 月';
const dayLabel = (d: string) => monthLabel(d) + ' ' + Number(d.slice(-2)) + ' 日';
const md = (v: string) => v.slice(5).replace('-', '/');
const week = ['一', '二', '三', '四', '五', '六', '日'];
const fullLabel = ({ from, to }: Filter) =>
  !from ? '全部历史' : from === to ? dayLabel(from) : dayLabel(from) + ' 至 ' + dayLabel(to!);
const shortLabel = ({ from, to }: Filter, today: string) => {
  if (!from) return '全部历史';
  if (from === to)
    return from.slice(0, 4) === today.slice(0, 4)
      ? +from.slice(5, 7) + ' 月 ' + +from.slice(-2) + ' 日'
      : from.replaceAll('-', '/');
  const long = from.slice(0, 4) !== today.slice(0, 4);
  const d = (v: string) => (long ? v.slice(2).replaceAll('-', '/') : md(v));
  return d(from) + '–' + d(to!);
};
export function TimeFilter({
  period,
  setPeriod,
  activeDays,
  en,
}: {
  period: Filter;
  setPeriod: (p: Filter) => void;
  activeDays: Set<string>;
  en: boolean;
}) {
  const today = localDay(new Date());
  const firstDay = [...activeDays].reduce((a, b) => (a < b ? a : b), today);
  const previousEnd = dayOffset(firstOf(today), -1);
  const monthStart = dayOffset(firstOf(previousEnd), Math.min(Number(today.slice(-2)), Number(previousEnd.slice(-2))));
  const englishDate = (d: string) =>
    new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const shown = period.from ? period : { from: firstDay, to: today };
  const rangeLabel = en
    ? period.from
      ? englishDate(period.from) + (period.from !== period.to ? ' – ' + englishDate(period.to!) : '')
      : 'All time'
    : fullLabel(period);
  const trigger = useRef<HTMLButtonElement>(null),
    dialog = useRef<HTMLElement>(null);
  const [open, toggle] = useState(false);
  const [range, asRange] = useState(false);
  const [start, anchor] = useState('');
  const [hover, preview] = useState('');
  const [month, view] = useState(firstOf(today));
  const [cursor, move] = useState(today);
  const weekday = (new Date(month + 'T12:00:00').getDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => dayOffset(month, i - weekday));
  const last = firstOf(today);
  function show() {
    const initial = period.to || today;
    view(firstOf(initial));
    move(initial);
    asRange(!!period.from && period.from !== period.to);
    anchor('');
    preview('');
    toggle(true);
  }
  function close(focus = false) {
    toggle(false);
    anchor('');
    preview('');
    if (focus) trigger.current?.focus({ preventScroll: true });
  }
  function apply(from?: string, to?: string) {
    setPeriod(from ? { from, to: to || from } : {});
    close(true);
  }
  function choose(d: string) {
    if (d > today) return;
    if (!range) return apply(d);
    if (!start) {
      anchor(d);
      move(d);
      preview('');
      view(firstOf(d));
      return;
    }
    apply(...[start, d].sort());
  }
  function state(v: boolean) {
    asRange(v);
    preview('');
    anchor('');
  }
  function flip(n: number) {
    const next = shift(month, n);
    if (next > last) return;
    view(next);
    move(next);
    preview('');
  }
  function key(e: React.KeyboardEvent) {
    if (!(e.target instanceof HTMLElement)) return;
    const d = e.target.dataset.day;
    if (!d) return;
    const diff: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -7, ArrowDown: 7 };
    let next = '';
    if (diff[e.key]) next = dayOffset(d, diff[e.key]);
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      const m = shift(d, e.key === 'PageUp' ? -1 : 1);
      next = dayOffset(m, Math.min(+d.slice(-2), +dayOffset(shift(m, 1), -1).slice(-2)) - 1);
    } else if (e.key === 'Home') next = firstOf(d);
    else if (e.key === 'End') next = dayOffset(shift(d, 1), -1);
    else return;
    e.preventDefault();
    if (next > today) next = today;
    move(next);
    preview(next);
    view(firstOf(next));
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('[data-day="' + next + '"]')?.focus());
  }
  const applies = !!period.from && (period.from !== period.to) === range;
  const [a, b] = start ? [start, hover || start].sort() : applies ? [period.from ?? '', period.to ?? ''] : ['', ''];
  const span = a && b ? 1 + Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : 0;
  const withRecords = a && b ? [...activeDays].filter((d) => d >= a && d <= b).length : 0;
  const caption = en
    ? start
      ? hover && hover !== start
        ? md(a!) + ' – ' + md(b!) + ' · ' + span + ' days'
        : 'Select end date'
      : range
        ? 'Select dates'
        : 'Select day'
    : start
      ? hover && hover !== start
        ? md(a) + ' – ' + md(b) + ' · ' + span + ' 天'
        : md(start) + ' 起，选结束日期'
      : range
        ? applies
          ? '已选 ' + span + ' 天，' + withRecords + ' 天有记录'
          : '选择开始日期'
        : applies
          ? withRecords
            ? '当日有阅读记录'
            : '当日无阅读记录'
          : '选择一天';
  return (
    <div
      className="date-root nodrag nopan"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
      }}
    >
      <button
        type="button"
        className="date-switch"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={(en ? 'Dates, ' : '时间范围，') + rangeLabel}
        data-tooltip={open ? undefined : period.from ? rangeLabel : en ? 'Choose dates' : '选择日期'}
        data-filtered={!!period.from}
        ref={trigger}
        onClick={() => (open ? close() : show())}
      >
        <CalendarDays size={16} />
        <span>{en && shown.from === shown.to ? englishDate(shown.from!) : shortLabel(shown, today).replace('–', ' – ')}</span>
        <ChevronDown className="drop" size={14} />
      </button>
      <div className="quick-days" role="group" aria-label={en ? 'Date presets' : '快捷范围'}>
        <button type="button" aria-pressed={!period.from} onClick={() => setPeriod({})}>
          {en ? 'All time' : '全部历史'}
        </button>
        <button
          type="button"
          aria-pressed={period.from === monthStart && period.to === today}
          onClick={() => setPeriod({ from: monthStart, to: today })}
        >
          {en ? 'Past month' : '最近一个月'}
        </button>
      </div>
      {open && (
        <CanvasPopup
          trigger={trigger}
          panel={dialog}
          close={close}
          label={en ? 'Choose dates' : '筛选阅读时间'}
          className="date-pop"
        >
          <div className="day-modes" role="group" aria-label={en ? 'Date selection mode' : '选择方式'}>
            <button aria-pressed={!range} onClick={() => state(false)}>
              {en ? 'Single day' : '单日'}
            </button>
            <button aria-pressed={range} onClick={() => state(true)}>
              {en ? 'Date range' : '日期范围'}
            </button>
          </div>
          <div className="month-heading">
            <button className="icon" aria-label={en ? 'Previous month' : '上个月'} onClick={() => flip(-1)}>
              <ChevronLeft size={16} />
            </button>
            <strong aria-live="polite">
              {en
                ? new Date(month + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
                : monthLabel(month)}
            </strong>
            <button className="icon" aria-label={en ? 'Next month' : '下个月'} disabled={month >= last} onClick={() => flip(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="calendar-days" onKeyDown={key} onPointerLeave={() => preview('')}>
            {(en ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] : week).map((w) => (
              <span key={w} className="calendar-label">
                {w}
              </span>
            ))}
            {cells.map((d) => {
              const logged = activeDays.has(d);
              const selected = d === a || d === b;
              const covered = a && b && d >= a && d <= b;
              return (
                <div key={d} className="day-cell" data-fill={!!covered && a !== b} data-start={d === a} data-end={d === b}>
                  <button
                    data-day={d}
                    aria-label={en ? englishDate(d) + (logged ? ', active' : '') : dayLabel(d) + (logged ? '，有阅读记录' : '')}
                    data-active={logged}
                    data-near={firstOf(d) !== month}
                    aria-current={d === today ? 'date' : undefined}
                    aria-pressed={!!covered}
                    data-edge={selected}
                    disabled={d > today}
                    tabIndex={d === cursor ? 0 : -1}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== 'touch' && d <= today) preview(d);
                    }}
                    onClick={() => choose(d)}
                  >
                    {Number(d.slice(-2))}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="calendar-foot">
            <span className="read-dot">
              <i />
              {en ? 'Active days' : '有阅读记录'}
            </span>
            <span className="date-instruction" aria-live="polite">
              {caption}
            </span>
          </div>
        </CanvasPopup>
      )}
    </div>
  );
}
