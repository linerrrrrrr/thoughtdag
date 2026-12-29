import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, History, Loader2, X, RotateCcw } from 'lucide-react';
import { useStore } from '../../store';
import { recallTokens, recallMore, recallHeld } from '../../lib/recall';
import { JUDGE_LABELS, type JudgeProviderId } from '../../lib/judge';
import { useT, fmt } from '../../i18n';
import RecallSourceMeta from '../ui/RecallSourceMeta';
import type { RecallItem, RecallMeta } from '../../types';

// The selection remains editable after sending. Changes apply on the next ask.

const cardLine = (i: RecallItem): string => {
  if (i.card) return i.card;
  const firstLine = i.text.replace(/^\*\*Q\*\*\s*/i, '').split('\n').map((l) => l.replace(/^[#*>\s-]+/, '').trim()).find((l) => l.length > 0) ?? '';
  return firstLine.slice(0, 120);
};

export default function RecallSection({ nodeId, items, meta, recallOn, progress }: { nodeId: string; items: RecallItem[] | undefined; meta?: RecallMeta; recallOn: boolean; progress?: { done: number; total: number } | null }) {
  const t = useT();
  const contentId = useId();
  const [open, setOpen] = useState(true);
  const [how, setHow] = useState(false);
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const [more, setMore] = useState<'idle' | 'busy' | 'none'>('idle');
  const [heldBusy, setHeldBusy] = useState(false);
  if (!recallOn) {
    // off: no menu; a node that still carries items from an earlier ask says so in one line
    if (!items?.length) return null;
    return <section className="px-4 py-2 border-b border-line text-control text-ink-faint" data-recall-section data-recall-off>{fmt(t('panel.recallOffHint'), { n: items.length })}</section>;
  }
  const loadMore = async () => {
    setMore('busy');
    try { const n = await recallMore(nodeId); setMore(n === 0 ? 'none' : 'idle'); } catch { setMore('idle'); }
  };
  // leaving an item out changes the context: a step
  const toggle = (id: string) => {
    useStore.getState().pushHistory();
    useStore.setState((s) => ({
      nodes: s.nodes.map((n) => (n.id === nodeId
        ? { ...n, data: { ...n.data, recallItems: (n.data.recallItems ?? []).map((i) => (i.id === id ? { ...i, excluded: !i.excluded } : i)) } }
        : n)),
    }));
    useStore.getState().pushHistory();
  };
  const total = recallTokens(items);
  const included = items?.filter((i) => !i.excluded).length ?? 0;
  const excerpts = (items ?? []).some((i) => !i.dossier);
  return (
    <section className="panel-card" data-recall-section>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={open ? contentId : undefined}
        data-disclosure="panel" className="focus-material-heading gap-2">
        <ChevronRight data-disclosure-indicator size={14} strokeWidth={1.75} className="text-ink-faint" aria-hidden />
        <History size={14} strokeWidth={1.75} className="text-accent" />
        <span data-disclosure-label className="font-medium text-ink flex-1">{t('panel.recall')}</span>
        {!!items?.length && <span className="text-metadata-value text-ink-faint tabular-nums whitespace-nowrap" data-disclosure-meta data-recall-total>{total} tokens</span>}
      </button>
      {open && (
        <div id={contentId} className="focus-material-body space-y-2">
          {!items && <p className="text-control text-ink-faint italic" data-recall-progress={progress ? `${progress.done}/${progress.total}` : undefined}>{progress ? fmt(t('panel.recallJudging'), { done: progress.done, total: progress.total }) : t('panel.recallEmpty')}</p>}
          {items && items.length === 0 && <p className="text-control text-ink-faint italic">{t('panel.recallNone')}</p>}
          {items && items.length > 0 && <p className="text-control text-ink-muted" data-recall-lead aria-live="polite">
            {included ? fmt(t(included < items.length ? 'panel.recallAdjusted' : 'panel.recallLead'), { n: included }) : t('panel.recallAllOff')}
          </p>}
          {(items ?? []).map((i) => (
            <div key={i.id} className={`rounded-content border px-3 pt-1 pb-3 ${i.dossier ? 'border-accent/40 bg-accent/10' : 'border-line/70 bg-card'}`} data-recall-item={i.excluded ? 'excluded' : 'included'} data-recall-item-kind={i.dossier ? 'dossier' : i.kind}>
              <div className="focus-material-entry">
                <button onClick={() => setUnfolded(unfolded === i.id ? null : i.id)} aria-expanded={unfolded === i.id} className="flex-1 min-w-0 text-left">
                  <div className={`text-control break-words ${i.excluded ? 'text-ink-faint line-through' : 'text-ink'}`}>{i.dossier ? fmt(t('dossier.title'), { name: i.dossier.name }) : cardLine(i)}</div>
                  <RecallSourceMeta runner={i.runner} at={i.dossier?.updatedAt ?? i.at} origin={i.file} updated={!!i.dossier}>
                    <span className="text-metadata-value tabular-nums whitespace-nowrap">{i.card ? i.cardTokens ?? 0 : i.tokens} tokens</span>
                    {i.relevance !== undefined && <span className="sr-only" data-recall-relevance>{i.relevance.toFixed(2)}</span>}
                  </RecallSourceMeta>
                </button>
                <button
                  onClick={() => toggle(i.id)}
                  className="shrink-0 text-ink-faint hover:text-ink w-6 h-6 rounded-control flex items-center justify-center hover:bg-wash transition-colors"
                  aria-label={i.excluded ? t('panel.recallInclude') : t('panel.recallExclude')}
                  data-tooltip={i.excluded ? t('panel.recallInclude') : t('panel.recallExclude')}
                  data-recall-item-toggle
                >
                  {i.excluded ? <RotateCcw size={12} strokeWidth={1.75} /> : <X size={12} strokeWidth={1.75} />}
                </button>
              </div>
              {unfolded === i.id && (
                <div className="mt-3 text-body text-ink-muted whitespace-pre-wrap break-words max-h-[260px] overflow-y-auto border-l-2 border-line pl-2 nowheel" data-recall-item-text>{i.card && !i.dossier && <div className="mb-2 text-ink"><span className="text-ink-faint">{t('panel.recallCardLabel')} </span>{i.card}</div>}{i.text}</div>
              )}
            </div>
          ))}
          {items && items.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button onClick={() => setHow((v) => !v)} className="text-control text-ink-faint hover:text-ink flex items-center gap-1" data-recall-how>
                {how ? <ChevronDown size={11} /> : <ChevronRight size={11} />} {t('panel.recallHow')}
              </button>
              {excerpts && (
                <button onClick={() => void loadMore()} disabled={more !== 'idle'} className="text-control text-accent hover:bg-accent/10 px-1.5 py-0.5 rounded-tag disabled:opacity-50 flex items-center gap-1" data-recall-more>
                  {more === 'busy' && <Loader2 size={11} className="animate-spin" />}
                  {more === 'none' ? t('panel.recallNoMore') : t('panel.recallMore')}
                </button>
              )}
            </div>
          )}
          {how && meta && (
            <div className="text-control text-ink-muted space-y-0.5 pl-4 border-l border-line" data-recall-meta>
              {!!meta.topics?.length && <div data-recall-topics>{fmt(t('panel.recallTopics'), { t: meta.topics.map((x) => `${x.name} ${x.p.toFixed(2)}`).join(' · ') })}</div>}
              {meta.detail !== undefined && <div data-recall-detail>{fmt(t(meta.detail >= 0.5 ? 'panel.recallDetailYes' : 'panel.recallDetailNo'), { p: meta.detail.toFixed(2) })}</div>}
              {meta.corrections.map((c) => <div key={c.from}>{fmt(t('panel.recallCorrected'), { a: c.from, b: c.to })}{c.p !== undefined ? ` · ${c.p.toFixed(2)}` : ''}</div>)}
              {meta.pool > 0 && <div>{fmt(t('panel.recallKept'), { n: meta.pool, k: (items ?? []).filter((i) => !i.dossier).length })}{meta.dropped ? ` · ${fmt(t('panel.recallDropped'), { n: meta.dropped })}` : ''}</div>}
              {!!meta.heldBack?.length && (
                <div className="flex items-center gap-2" data-recall-held>
                  <span>{fmt(t('panel.recallHeld'), { n: meta.heldBack.length })}</span>
                  <button onClick={() => { setHeldBusy(true); void recallHeld(nodeId).finally(() => setHeldBusy(false)); }} disabled={heldBusy} className="text-accent hover:bg-accent/10 px-1.5 py-0.5 rounded-control disabled:opacity-50" data-recall-held-add>{heldBusy ? '…' : t('panel.recallHeldAdd')}</button>
                </div>
              )}
              {meta.budget ? <div className="flex items-center gap-2 flex-wrap">{fmt(t('panel.recallUsed'), { b: meta.budget, u: total })}</div> : null}
              {meta.reach && <div>{fmt(t('panel.recallReach'), { r: t(meta.reach === 'light' ? 'recall.reachLight' : meta.reach === 'deep' ? 'recall.reachDeep' : 'recall.reachFull') })}</div>}              {meta.judge && <div>{fmt(t('panel.recallJudge'), { j: JUDGE_LABELS[meta.judge.provider as JudgeProviderId] ?? meta.judge.provider })} · {t(meta.judge.calibrated ? 'judge.calibrated' : 'judge.uncalibrated')}</div>}
              {meta.judgeError && <div className="text-warning">{fmt(t('panel.recallJudgeFailed'), { e: meta.judgeError })}</div>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
