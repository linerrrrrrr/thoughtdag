import { useId, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { X, Pause, Play, SlidersHorizontal } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { useStore } from '../../store';
import { recordKey, type ReadingSource } from '../../lib/reading/model';
import { updateRecord } from '../../lib/reading/records';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import CanvasSettingSwitch from '../CanvasSettingSwitch';
import { ReadingHistory } from '../ReadingTools';
import type { ReviewView } from './review';
import type { Summary } from './summary.mjs';
import { ReadingOverview } from './ReadingOverview';
import { duration } from './duration';
import type { Metric } from './DailyTrend';
import { isImeComposing } from '../../utils';
import type { Palette } from './palette';
import { ColorMenu } from './canvas-picker';
import { CanvasPopup } from './canvas-popup';
import { trendDays } from './canvas-days';
import './popup.css';
import './ReadingCard.css';

export interface ReviewOptions {
  metric: Metric;
  config: Palette;
  peek: string;
  includeInferred: boolean;
  map: boolean;
}
interface Props {
  view: ReviewView;
  detail: boolean;
  en: boolean;
  summary: Summary;
  today: string;
  opts: ReviewOptions;
  update: (patch: Partial<ReviewOptions>) => void;
  close: () => void;
  leave: () => void;
  source: ReadingSource;
  limit: string | null;
  loading: boolean;
  error: boolean;
}

export function LensSettings({ paper, en }: { paper: ReviewView; en: boolean }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  const open = card !== null;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const label = en ? 'Text lens settings' : '逐字镜设置';
  const { waveSlot, waveGroup } = paper;
  useLayoutEffect(() => {
    if (!open || !waveGroup) return;
    controls.current?.append(waveGroup);
    return () => waveGroup.remove();
  }, [open, waveGroup]);
  if (!waveSlot || !waveGroup) return null;
  return (
    <>
      {createPortal(
        <button ref={trigger} type="button" className="pdf-document-tool" data-action="wave-settings"
          aria-label={label} data-tooltip={open ? undefined : label} aria-haspopup="dialog" aria-expanded={open}
          onClick={({ currentTarget }) => setCard(open ? null :
            currentTarget.closest<HTMLElement>('[data-reading-slot]') ?? currentTarget.closest<HTMLElement>('[data-history-card]'))}>
          <SlidersHorizontal size={15} />
        </button>,
        waveSlot,
      )}
      {card && (
        <CanvasPopup trigger={trigger} panel={panel} label={label} className="lens-pop" matchWidth={card} close={() => setCard(null)}>
          <div ref={controls} />
        </CanvasPopup>
      )}
    </>
  );
}

export function PdfActivityCard({
  view: paper,
  detail,
  en,
  summary,
  today,
  opts,
  update,
  close,
  leave,
  source,
  limit,
  loading,
  error,
}: Props) {
  const [view, setView] = useState(0);
  const viewId = useId();
  const aids = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { tools } = paper;
    if (!tools) return;
    aids.current?.append(tools);
    return () => tools.remove();
  }, [paper]);

  const sourceKey = recordKey(source);
  const paused = useStore((state) => !!state.readingRecords[sourceKey]?.paused);
  const t = useT();
  const toggleLabel = t(paused ? 'reading.resume' : 'reading.pause');
  const body = useRef<HTMLElement>(null);
  const { rows, seconds, parts, revisits = 0 } = summary;
  const { metric, config, includeInferred, map } = opts;
  const time = metric === 'time';
  const title = t('sideChat.reading');
  const closeLabel = fmt(t('common.closeNamed'), { name: title });
  useDismissableLayer({
    open: true,
    refs: [body],
    priority: 3,
    dismissOnOutside: detail,
    restoreFocus: false,
    ignoreOutside: (e) =>
      e.target instanceof Element &&
      (paper.el.contains(e.target) ||
        !!e.target.closest('[data-reading-popup],[data-document-actions-menu],[data-document-more],[data-focus-guide]')),
    onDismiss: close,
  });
  const breakdown = [
    ['tip', '拖选末端', 'Selection endpoint'],
    ['advance', '逐字推进', 'Guided advance'],
    ['wave-rest', '逐字停顿', 'Guided stops'],
    ['frame', '聚焦框', 'Focus frame'],
  ] as const;
  const estimateHint = en
    ? 'Based on text visible between valid selections. Estimates do not add selections.'
    : '根据两次有效划读之间的可见文字估计默读时长，不增加划读次数';
  const countHint = en
    ? `Each drag, keyboard selection or direct highlight counts once. Revisits within a drag are counted separately (${revisits.toLocaleString()}).`
    : `一次拖选、连续键盘选中或独立标注各算一次，选后标注不重复计数。拖选中回读共 ${revisits.toLocaleString()} 次，单独统计。`;
  const totalMs = seconds * 1000;
  const renderTime = (ms: number) =>
    duration(ms / 1000, en).map(([n, u]) => (
      <span key={u}>
        <b>{n}</b> {u}
      </span>
    ));
  const note = error
    ? en
      ? 'Unable to load'
      : '记录读取失败'
    : loading
      ? en
        ? 'Loading…'
        : '正在读取…'
      : paused
        ? en
          ? 'Paused'
          : '已暂停'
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
        <strong className="text-title">{title}</strong>
        {note && (
          <span className="text-meta" role="status">
            {note}
          </span>
        )}
        <button
          className="canvas-toolbar-button nodrag"
          type="button"
          data-reading-pause=""
          aria-label={toggleLabel}
          data-tooltip={toggleLabel}
          onClick={() => updateRecord(source, (record) => ({ ...record, paused: !record.paused }))}
        >
          {paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
        {detail && (
          <button
            className="canvas-toolbar-button nodrag"
            type="button"
            data-hide-stats
            aria-label={closeLabel}
            data-tooltip={closeLabel}
            onClick={close}
          >
            <X size={17} />
          </button>
        )}
      </header>
      <section className="rc-card text-control nodrag" aria-label={en ? 'Reading statistics' : '阅读统计'}>
        <div className="rc-body nowheel">
          <div className="hist-aids" ref={aids} />
          <LensSettings paper={paper} en={en} />
          <ColorMenu
            {...{ config, isTime: time, en, limit, map }}
            toggleMap={() => update({ map: !map })}
            setConfig={(config) => update({ config })}
            tryName={(peek) => update({ peek })}
          />
          <div className="rc-switch rc-tabs" role="tablist" aria-label={en ? 'Reading view' : '阅读视图'}>
            {(en ? ['Overview', 'Reads & pauses'] : ['阅读概览', '划读与停留次数']).map((name, i) => (
              <button
                type="button"
                key={i}
                role="tab"
                id={viewId + '-tab-' + i}
                aria-selected={view === i}
                aria-controls={viewId + '-page-' + i}
                tabIndex={view === i ? 0 : -1}
                onClick={() => setView(i)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  const target = { ArrowLeft: 1 - i, ArrowRight: 1 - i, Home: 0, End: 1 }[e.key];
                  if (target === undefined) return;
                  e.preventDefault();
                  setView(target);
                  e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <div
            className="rc-overview"
            role="tabpanel"
            id={viewId + '-page-0'}
            aria-labelledby={viewId + '-tab-0'}
            hidden={view !== 0}
          >
            {view === 0 && (
              <ReadingOverview {...{ rows, metric, en, update, countHint, today }}>
                <div className="hist-sections">
                  <div data-breakdown="" role="group" aria-label={en ? 'Time breakdown' : '时长明细'}>
                    <div className="hist-breakdown">
                      {breakdown.map(([key, zh, english]) => (
                        <div key={key} data-time-source={key} data-ms={parts[key]}>
                          <span>{en ? english : zh}</span>
                          <i aria-hidden="true">
                            <i style={{ width: (totalMs ? (100 * parts[key]) / totalMs : 0) + '%' }} />
                          </i>
                          <span>{renderTime(parts[key])}</span>
                        </div>
                      ))}
                    </div>
                    <div
                      className="hist-inferred"
                      data-time-source="inferred"
                      data-muted={!includeInferred || undefined}
                    >
                      <CanvasSettingSwitch
                        label={en ? 'Include estimated reading' : '计入推算默读'}
                        labelAction={<span className="hist-estimate">{renderTime(parts.inferred)}</span>}
                        checked={includeInferred}
                        onChange={() => update({ includeInferred: !includeInferred })}
                        data-inferred-switch=""
                        data-inferred-ms={parts.inferred}
                        data-tooltip={estimateHint}
                      />
                    </div>
                  </div>
                </div>
              </ReadingOverview>
            )}
          </div>
          <div
            className="rc-counts nowheel"
            role="tabpanel"
            id={viewId + '-page-1'}
            aria-labelledby={viewId + '-tab-1'}
            hidden={view !== 1}
          >
            {view === 1 && (
              <>
                <ReadingCounts counts={summary.counts} en={en} />
                <div className="rc-tools">
                  <ReadingHistory source={source} close={leave} pdfReview />
                </div>
              </>
            )}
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

export function ReadingCounts({ counts, en }: { counts: Summary['counts']; en: boolean }) {
  const groups = [
    {
      key: 'selections',
      title: en ? 'Selections' : '划读',
      items: [
        ['drag', en ? 'Drag selection' : '拖选文字'],
        ['select', en ? 'Keyboard' : '键盘选中'],
        ['pen', en ? 'Direct highlight' : '独立标注'],
      ],
    },
    {
      key: 'pauses',
      title: en ? 'Pauses' : '停留',
      items: [
        ['tip', en ? 'Selection endpoint' : '拖选末端'],
        ['wave-rest', en ? 'Guided stops' : '逐字停顿'],
        ['frame', en ? 'Focus frame' : '聚焦框'],
      ],
    },
  ] as const;
  return (
    <div className="rc-stat-groups">
      {groups.map(({ key, title, items }) => {
        const total = items.reduce((n, [id]) => n + counts[id], 0);
        const pct = items.map(([id]) => (total ? (counts[id] * 100) / total : 0));
        const rounded = pct.map(Math.floor);
        if (total) {
          const missing = 100 - rounded.reduce((sum, n) => sum + n, 0);
          pct
            .map((n, i) => ({ i, frac: n - rounded[i] }))
            .sort((a, b) => b.frac - a.frac)
            .slice(0, missing)
            .forEach(({ i }) => rounded[i]++);
        }
        return (
          <section className="rc-distribution" key={key} aria-label={title} data-count-kind={key}>
            <div className="rc-group-heading">
              <strong>{title}</strong>
              <span className="text-meta">{en ? `Last ${trendDays} days` : `近 ${trendDays} 天`}</span>
              <span className="rc-count-total" data-count={total}>
                <b className="text-section">{total.toLocaleString()}</b>
                {!en && ' 次'}
              </span>
            </div>
            <div className="rc-proportion" aria-hidden="true">
              {items.map(([id], i) => (
                <i key={id} data-order={i} style={{ width: pct[i] + '%' }} />
              ))}
            </div>
            {items.map(([id, name], i) => (
              <div className="rc-count-row" key={id} data-kind={id} data-count={counts[id]}>
                <i aria-hidden="true" data-order={i} />
                <span>{name}</span>
                <span>
                  {counts[id].toLocaleString()}
                  {en ? '' : ' 次'}
                </span>
                <span className="text-meta">
                  {total ? (counts[id] > 0 && !rounded[i] ? '<1' : rounded[i]) + '%' : '—'}
                </span>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
