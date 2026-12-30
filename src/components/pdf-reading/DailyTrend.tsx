import { useMemo, type ButtonHTMLAttributes } from 'react';
import { Pin } from 'lucide-react';
import { dayOffset, trendDays } from './canvas-days';
import type { Summary } from './summary.mjs';

export type Metric = 'time' | 'count';
type ChartProps = {
  lookup: ReadonlyMap<string, Summary['rows'][number]>;
  from: string;
  today: string;
  metric: Metric;
  en: boolean;
  slotProps: (day: string, grid: boolean) => ButtonHTMLAttributes<HTMLButtonElement>;
  info: { when: string; howLong: string; reads: string } | null;
  current?: string;
  pinned?: string;
  clear: () => void;
};

const formatDay = (d: string, en: boolean) =>
  en
    ? new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(d + 'T12:00:00'))
    : d.slice(5).replace('-', '/');
function scale(max: number) {
  const v = Math.max(1, max / 3);
  const power = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * power >= v) ?? 10) * power;
}

export function DailyTrend({ lookup, metric, from, today, en, slotProps, current, info, pinned, clear }: ChartProps) {
  const blocks = useMemo(
    () =>
      Array.from({ length: trendDays }, (_, i) => {
        const date = dayOffset(from, i);
        return lookup.get(date) ?? { date, seconds: 0, count: 0 };
      }),
    [lookup, from]
  );
  const pct = (v: number) => (v / trendDays) * 100 + '%';
  const date = (i: number) => blocks[i].date;
  const time = metric === 'time';
  const values = blocks.map((b) => (time ? b.seconds : b.count));
  const peak = Math.max(...values);
  const seconds = time && peak < 120;
  const unit = time ? (seconds ? (en ? 'sec' : '秒') : en ? 'min' : '分') : en ? 'reads' : '次';
  const divisor = time && !seconds ? 60 : 1;
  const step = time ? scale(peak / divisor) : Math.ceil(scale(peak));
  const max = step * 3 * divisor;
  const stamp = (i: number) => (date(i) === today ? (en ? 'Today' : '今天') : formatDay(date(i), en));
  const unpin = en ? 'Unpin this day (Esc)' : '取消固定日期（Esc）';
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
      <div className="rc-grid" data-chart-plot>
        <div className="rc-plot" role="group" aria-label={en ? 'Daily trends' : '每日趋势'}>
          {[3, 2, 1, 0].map((i) => (
            <i className="rc-gridline" key={i} style={{ bottom: (i * 100) / 3 + '%' }} />
          ))}
          {blocks.map((b, i) => {
            const day = b.date;
            return (
              <button
                type="button"
                className="rc-bin"
                key={day}
                {...slotProps(day, false)}
                data-date={day}
                data-seconds={b.seconds}
                data-visits={b.count}
                data-today={day === today || undefined}
                style={{ left: pct(i), width: pct(1) }}
              >
                {values[i] > 0 && <span className="rc-bar" style={{ height: (values[i] / max) * 100 + '%' }} />}
              </button>
            );
          })}
          {peak === 0 && (
            <div className="rc-quiet">
              <span>{en ? `No activity in these ${trendDays} days` : `这 ${trendDays} 天暂无记录`}</span>
            </div>
          )}
        </div>
        {info ? (
          <div className="rc-readout text-meta" data-readout={current} data-locked={!!pinned || undefined}>
            <div className="rc-when">
              {pinned === current && (
                <button type="button" data-unpin="" aria-label={unpin} data-tooltip={unpin} onClick={clear}>
                  <Pin size={13} />
                </button>
              )}
              <strong>
                {info.when.slice(0, 5)}
                <span>{info.when.slice(5)}</span>
              </strong>
            </div>
            <div className="rc-pair">
              <b>{info.howLong}</b>
              <i>·</i>
              <b>{info.reads}</b>
            </div>
          </div>
        ) : (
          <div className="rc-ticks text-meta" aria-hidden>
            {Array.from({ length: 7 }, (_, i) => (
              <span key={i} style={{ left: (i * 100) / 6 + '%' }}>
                {stamp(Math.round((i * (trendDays - 1)) / 6))}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
