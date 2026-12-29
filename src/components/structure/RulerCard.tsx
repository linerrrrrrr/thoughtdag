import { useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useStore } from '../../store';
import { fmt, useI18n, useT } from '../../i18n';
import type { Attachment } from '../../types';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { overviewRulerTicks, rulerDisplay, type OverviewRulerMark, type OverviewRulerTick } from '../../lib/overview-ruler';
import { withConversationStructure } from '../../lib/structure/conversation';
import type { RulerOptions as Options } from '../../lib/structure/model';
import type { StructureSession } from '../../lib/structure/use-structure';
import { RulerIcon } from '../StructureEntry';
import './RulerCard.css';

interface CardProps { file: Attachment; nodeId: string; session: StructureSession }
type Kind = 'chapter' | 'section' | 'highlight';
const kindOf = (mark: OverviewRulerMark): Kind => mark.chapter?.kind ?? 'highlight';

// Preserve document density. Only move marks that would collide at this scale.
function miniatureTops(ticks: OverviewRulerTick[], span: number) {
  const gap = Math.min(2.45, span * .53 / Math.max(1, ticks.length - 1));
  const positions: number[] = [];
  ticks.forEach(({ mark }, i) => positions.push(Math.max(mark.fraction * span, i ? positions[i - 1] + gap : 0)));
  for (let i = ticks.length - 1; i >= 0; i--) positions[i] = Math.min(positions[i], i < ticks.length - 1 ? positions[i + 1] - gap : span);
  return positions;
}

function RulerPreview({ ticks, hidden, focus, count, rows }: {
  ticks: OverviewRulerTick[]; hidden: boolean; focus?: number | Kind; count: number; rows: number;
}) {
  const t = useT();
  const groups = Math.max(1, Math.min(3, rows)), span = groups * 34 - 2;
  const positions = miniatureTops(ticks, span);
  const matches = (tick: OverviewRulerTick) => (tick.members ?? [tick.mark]).some(mark =>
    typeof focus === 'number' ? mark.chapter?.depth === focus : kindOf(mark) === focus);
  const focused = !!focus && ticks.some(matches);
  const notes = ticks.filter(tick => !tick.mark.chapter).length;
  const caption = hidden ? t('structure.rulerOff') : fmt(t('structure.ticks'), { n: ticks.length });
  const detail = hidden ? t('structure.rulerOffHint') : !ticks.length ? t('structure.noTicks') :
    count > ticks.length - notes ? fmt(t('structure.tickHint'), { n: count }) :
    notes ? fmt(t('structure.noteTicks'), { n: count, m: notes }) : fmt(t('structure.levelCount'), { n: count });
  const stroke = ticks.length < span * .45 ? 1.5 : ticks.length < span * .85 ? 1.08 : .68;
  return <figure className="ruler-preview" data-tooltip={detail} data-hidden={hidden}>
    <svg viewBox={'0 0 86 ' + (span + 18)} aria-hidden="true" fill="none">
      <rect x=".5" y=".5" width="85" height={span + 17} rx="6" className="ruler-sheet" />
      <g strokeLinecap="round" className="ruler-copy">
        {Array.from({ length: groups }, (_, g) => <g key={g} transform={'translate(10 ' + (13 + g * 34) + ')'}>
          <path d={'M0 0h' + [21, 26, 18][g]} strokeWidth="3.2" opacity=".85" />
          <path d={'M0 8h42M0 14h' + [37, 41, 39][g] + 'M0 20h' + [28, 23, 32][g]} strokeWidth="2.2" opacity=".53" />
        </g>)}
      </g>
      {!hidden && ticks.length > 0 && <g transform="translate(69 9)">
        <path d={'M0 -2V' + (span + 2)} stroke="var(--color-line)" />
        {ticks.map((tick, i) => {
          const depth = tick.mark.chapter?.depth, width = kindOf(tick.mark) === 'chapter' ? 20 : depth ? 13 : 16;
          return <path key={tick.mark.id} data-tick-depth={depth} d={'M' + (-width * .44) + ' ' + positions[i] + 'h' + (width * .88)}
            stroke={depth ? 'var(--color-accent)' : 'var(--ruler-highlight-color,var(--color-ink-muted))'} strokeLinecap="round"
            opacity={focused ? (matches(tick) ? 1 : .24) : .86} strokeWidth={depth ? stroke : 2.35} />;
        })}
      </g>}
    </svg>
    <figcaption><output aria-live="polite" aria-atomic="true" aria-description={detail}>{caption}</output></figcaption>
  </figure>;
}

function RulerOptions({ file, nodeId, session: s }: CardProps) {
  const t = useT(), lang = useI18n(state => state.lang);
  const { hidden = false, excludedDepths = [], noHeadings = false } = s.options ?? {};
  const [focus, highlight] = useState<number | Kind>();
  const data = useStore(state => state.nodes.find(node => node.id === nodeId)?.data);
  const preview = useMemo(() => {
    if (!data) return;
    if (!file.id) return { ...(s.index ? withConversationStructure(data, s.index) : data), attachments: [], rulerOptions: undefined };
    return { ...data, attachments: [{ ...file, readingStructure: s.index ?? file.readingStructure }], rulerOptions: undefined };
  }, [data, file, s.index]);
  const marks = useMemo(() => preview ? rulerDisplay(preview).visible
    .filter(mark => (mark.attachmentId ?? '') === file.id) : [], [preview, file.id]);
  const levels = useMemo(() => {
    const totals = new Map<number, number>();
    for (const mark of marks) {
      const depth = mark.chapter?.depth;
      if (depth) totals.set(depth, (totals.get(depth) ?? 0) + 1);
    }
    return [...totals].sort(([a], [b]) => a - b);
  }, [marks]);
  const enabled = (n: number) => !noHeadings && !excludedDepths.includes(n);
  const shown = useMemo(() => preview ? rulerDisplay({ ...preview, rulerOptions: s.options })
    .visible.filter(mark => (mark.attachmentId ?? '') === file.id) : [], [preview, file.id, s.options]);
  const ticks = useMemo(() => overviewRulerTicks(shown, 400), [shown]);
  const count = shown.filter(mark => mark.chapter).length;
  const kinds: [Kind, string, keyof Pick<Options, 'noChapters' | 'noSections' | 'noHighlights'>][] = [
    ['chapter', t('structure.chapters'), 'noChapters'],
    ['section', t('structure.subsections'), 'noSections'],
    ['highlight', t('highlight.title'), 'noHighlights'],
  ];
  const groups = kinds.filter(([kind]) => !file.id || (kind === 'highlight' && marks.some(mark => !mark.chapter)));
  function change(n: number) {
    const excluded = new Set(noHeadings ? levels.map(([n]) => n) : excludedDepths);
    if (excluded.has(n)) excluded.delete(n);
    else excluded.add(n);
    s.display({ excludedDepths: [...excluded].sort((a, b) => a - b), noHeadings: false });
  }
  return <>
    <button type="button" role="switch" className="ruler-master" aria-label={t('structure.ruler')}
      aria-checked={!hidden} onClick={() => s.display({ hidden: !hidden })}>
      <b>{t('structure.ruler')}</b><i aria-hidden="true" />
    </button>
    <div className="ruler-body">
      <div className="st-levels" role="group" aria-label={t(file.id ? 'structure.depths' : 'structure.markKinds')}>
        {!!file.id && levels.map(([n, k]) => {
          const label = fmt(t('structure.level'), { n: lang === 'zh' ? '一二三四五六七八九'[n - 1] ?? n : n });
          return <label key={n} onPointerEnter={e => { if (e.pointerType === 'mouse') highlight(n); }} onPointerLeave={() => highlight(undefined)}>
            <input type="checkbox" data-level={n} aria-label={label} aria-description={fmt(t('structure.levelCount'), { n: k })}
              checked={enabled(n)} disabled={hidden} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) highlight(n); }}
              onBlur={() => highlight(undefined)} onChange={() => change(n)} />
            <span className="ruler-check" aria-hidden="true"><Check size={13} strokeWidth={3.15} /></span>
            <span>{label}</span><small>{k}</small>
          </label>;
        })}
        {groups.map(([kind, label, field]) => {
          const total = marks.filter(mark => kindOf(mark) === kind).length;
          return <label key={kind} onPointerEnter={e => { if (total && e.pointerType === 'mouse') highlight(kind); }}
            onPointerLeave={() => highlight(undefined)}>
            <input type="checkbox" data-mark-kind={kind} aria-label={label} checked={!!total && !s.options?.[field]}
              disabled={hidden || !total} onFocus={() => highlight(kind)} onBlur={() => highlight(undefined)}
              onChange={e => s.display({ [field]: !e.currentTarget.checked })} />
            <span className="ruler-check" aria-hidden="true"><Check size={13} strokeWidth={3.15} /></span>
            <span>{label}</span><small>{total}</small>
          </label>;
        })}
        {!groups.length && !levels.length && <span className="no-depths">{t('structure.emptyTree')}</span>}
      </div>
      <RulerPreview rows={(file.id ? levels.length : 0) + groups.length} ticks={ticks} hidden={hidden} focus={focus} count={count} />
    </div>
  </>;
}

export default function RulerCard(props: CardProps) {
  const t = useT(), id = useId();
  const [open, expand] = useState(false);
  const button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [button, panel], priority: 3, dismissOnFocusOutside: true,
    restoreFocusRef: button, onDismiss: () => expand(false) });
  return <>
    <button type="button" className="st-depth" data-structure-visibility ref={button}
      data-tooltip={props.session.options?.hidden ? t('structure.rulerOffHint') : t('structure.rulerOnHint')}
      aria-label={t('structure.settings')} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => expand(!open)}>
      <RulerIcon /><span>{t('structure.settings')}</span><ChevronDown size={14} className="down" />
    </button>
    {open && <div ref={panel} id={id} role="group" aria-label={t('structure.settings')} data-tool="settings" className="st-ruler">
      <RulerOptions {...props} />
    </div>}
  </>;
}
