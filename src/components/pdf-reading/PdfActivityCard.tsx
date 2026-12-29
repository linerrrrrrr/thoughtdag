import { useRef, useState, useMemo, type HTMLAttributes } from 'react';
import { CalendarCheck2, ChartNoAxesColumn, ChevronRight, Minus, MousePointer2, Timer, X, ArrowLeft } from 'lucide-react';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import CanvasSettingSwitch from '../CanvasSettingSwitch';
import { ReadingHistory } from '../ReadingTools';
import type { ReadingSource } from '../../lib/reading/model';
import type { Summary } from './summary.mjs';
import { TimeFilter, type Filter } from './canvas-date';
import { duration } from './duration';
import { Timeline, type Metric } from './Timeline';
import type { Palette } from './palette';
import { ColorMenu } from './canvas-picker';
import './popup.css';
import './ReadingCard.css';

export interface ReviewOptions {
  metric: Metric;
  period: Filter;
  config: Palette;
  peek: string;
  includeInferred: boolean;
  map: boolean;
}
interface Props {
  detail: boolean;
  en: boolean;
  summary: Summary;
  opts: ReviewOptions;
  update: (patch: Partial<ReviewOptions>) => void;
  close: () => void;
  leave: () => void;
  source: ReadingSource;
  limit: string;
  loading: boolean;
  error: boolean;
}
function Time({ value, en }: { value: number; en: boolean }) {
  return (
    <>
      {duration(value, en).map(([n, u]) => (
        <span key={u}>
          <b>{n}</b> {u}
        </span>
      ))}
    </>
  );
}
export function PdfActivityCard({
  detail,
  en,
  summary,
  opts,
  update,
  close,
  leave,
  source,
  limit,
  loading,
  error,
}: Props) {
  const [audit, inspect] = useState(false);
  const body = useRef<HTMLElement>(null);
  const { rows, seconds, count, active, parts, revisits = 0 } = summary;
  const days = useMemo(() => new Set(rows.map((r) => r.date)), [rows]);
  const { metric, period, config, includeInferred } = opts;
  const setPeriod = (period: Filter) => update({ period });
  const time = metric === 'time';
  const Fold = detail ? X : Minus;
  const foldLabel = en ? 'Collapse reading activity' : '收起阅读记录';
  useDismissableLayer({
    open: true,
    refs: [body],
    priority: 3,
    dismissOnOutside: detail,
    restoreFocus: false,
    ignoreOutside: (e) =>
      e.target instanceof Element &&
      !!e.target.closest('[data-reading-popup],[data-review-controls],[data-document-actions-menu],[data-document-more]'),
    onDismiss: () => (audit ? inspect(false) : close()),
  });
  const breakdown = [
    ['tip', '拖选末端', 'Selection endpoint'],
    ['advance', '逐字推进', 'Guided advance'],
    ['wave-rest', '逐字停顿', 'Guided stops'],
    ['frame', '阅读框', 'Reading frame'],
    ['inferred', '推算默读', 'Estimated reading'],
  ] as const;
  const estimateHint = en
    ? 'Based on text visible between valid selections. Estimates do not add selections.'
    : '根据两次有效划读之间的可见文字估计默读时长，不增加划读次数';
  const countHint = en
    ? `Each drag, keyboard selection or direct highlight counts once. Revisits within a drag are counted separately (${revisits.toLocaleString()}).`
    : `一次拖选、连续键盘选中或独立标注各算一次，选后标注不重复计数。拖选中回读共 ${revisits.toLocaleString()} 次，单独统计。`;
  const max = Math.max(1, ...Object.values(parts));
  const note = error
    ? en
      ? 'Unable to load'
      : '记录读取失败'
    : loading
      ? en
        ? 'Loading…'
        : '正在读取…'
      : '';
  const events: HTMLAttributes<HTMLElement> = {
    onPointerDown: (e) => e.stopPropagation(),
    onMouseDown: (e) => e.stopPropagation(),
    onClick: (e) => e.stopPropagation(),
    onDoubleClick: (e) => e.stopPropagation(),
    onWheel: (e) => e.stopPropagation(),
    onKeyDown: (e) => {
      if (!['Escape', 'Tab'].includes(e.key)) e.stopPropagation();
    },
  };
  const card = (
    <>
      <header className={detail ? 'hist-head' : 'hist-head side-chat-head'} data-cursor="neutral">
        <ChartNoAxesColumn size={18} strokeWidth={1.85} />
        <strong className="text-title">{en ? 'Reading activity' : '阅读记录'}</strong>
        <span className="text-meta" role="status">
          {note}
        </span>
        <button
          className="canvas-toolbar-button nodrag"
          type="button"
          data-hide-stats
          aria-label={foldLabel}
          data-tooltip={foldLabel}
          onClick={close}
        >
          <Fold size={17} />
        </button>
      </header>
      <section className="rc-card text-control nodrag" aria-label={en ? 'Reading statistics' : '阅读统计'}>
        <div className="rc-body nowheel">
          <div className="rc-dates">
            <TimeFilter {...{ period, setPeriod, activeDays: days, en }} />
          </div>
          <div className="rc-metrics" role="group" aria-label={en ? 'Heatmap metric' : '热力图指标'}>
            <button
              type="button"
              aria-pressed={time}
              aria-label={en ? 'Dwell time' : '停留时长'}
              onClick={() => {
                update({ metric: 'time' });
                inspect(false);
              }}
              data-tooltip={
                includeInferred
                  ? en
                    ? 'Includes estimated silent reading. See the breakdown for each source.'
                    : '已计入推算默读，可在时长明细中查看各项来源'
                  : en
                    ? 'Endpoint, guided reading and frame time'
                    : '拖选末端、逐字推进与停顿、阅读框内的时间'
              }
            >
              <span className="rc-metric-label">
                <Timer size={16} />
                {en ? 'Dwell time' : '停留时长'}
              </span>
              <span className="rc-value" data-total-seconds={+seconds.toFixed(3)}>
                <Time value={seconds} en={en} />
              </span>
            </button>
            <button
              type="button"
              aria-pressed={!time}
              aria-label={en ? 'Selections' : '划读次数'}
              onClick={() => {
                update({ metric: 'count' });
                inspect(false);
              }}
              data-total-revisits={revisits}
              data-tooltip={countHint}
            >
              <span className="rc-metric-label">
                <MousePointer2 size={16} />
                {en ? 'Selections' : '划读次数'}
              </span>
              <span className="rc-value" data-total-count={count}>
                <span>
                  <b>{count.toLocaleString()}</b>
                  {en ? '' : ' 次'}
                </span>
              </span>
            </button>
            <div className="rc-days">
              <span className="rc-metric-label">
                <CalendarCheck2 size={16} />
                {en ? 'Active days' : '阅读天数'}
              </span>
              <span className="rc-value" data-total-days={active}>
                <span>
                  <b>{active}</b>
                  {en ? '' : ' 天'}
                </span>
              </span>
            </div>
          </div>
          <div className="hist-inferred">
            <CanvasSettingSwitch
              label={en ? 'Include estimated reading' : '计入推算默读'}
              checked={includeInferred}
              onChange={() => update({ includeInferred: !includeInferred })}
              data-inferred-switch=""
              data-tooltip={estimateHint}
            />
            <span className="text-meta" data-tooltip={estimateHint} data-inferred-ms={parts.inferred}>
              {parts.inferred > 0 && <Time value={parts.inferred / 1000} en={en} />}
            </span>
            <button type="button" data-breakdown="" onClick={() => inspect(!audit)}>
              {audit ? (
                <>
                  <ArrowLeft size={15} />
                  {en ? 'Timeline' : '时间轴'}
                </>
              ) : (
                <>
                  {en ? 'Breakdown' : '时长明细'}
                  <ChevronRight size={15} />
                </>
              )}
            </button>
          </div>
          {audit ? (
            <div className="hist-breakdown">
              {breakdown.map(([key, zh, english]) => (
                <div key={key} data-time-source={key} data-muted={(key === 'inferred' && !includeInferred) || undefined}>
                  <span>{en ? english : zh}</span>
                  <i>
                    <i style={{ width: (100 * parts[key]) / max + '%' }} />
                  </i>
                  <span>
                    <Time en={en} value={parts[key] / 1000} />
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <Timeline {...{ rows, metric, period, setPeriod, en }} />
          )}
          <ColorMenu
            {...{ config, isTime: time, en, limit }}
            setConfig={(config) => update({ config })}
            tryName={(peek) => update({ peek })}
          />
          <div className="hist-record">
            <ReadingHistory pdfReview source={source} close={leave} />
          </div>
        </div>
      </section>
    </>
  );
  const classes = 'hist-card text-control nowheel nopan';
  return detail ? (
    <section
      ref={body}
      className={classes}
      data-history-card=""
      data-detail-activity=""
      data-type-surface="reading"
      data-cursor="neutral"
      {...events}
    >
      {card}
    </section>
  ) : (
    <section
      ref={body}
      className={classes}
      data-history-card=""
      data-reading-stats="document"
      data-type-surface="conversation"
      data-cursor="neutral"
      {...events}
    >
      {card}
    </section>
  );
}
