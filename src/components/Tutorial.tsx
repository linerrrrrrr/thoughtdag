import { useDismissableLayer } from '../lib/use-dismissable-layer';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useUiStore } from '../lib/ui-store';
import { useT, useI18n, fmt } from '../i18n';
import { COLORS } from '../lib/constants';

// Miniature diagrams for each concept — same visual language as the canvas:
// solid accent chains, highlighted passages, and gently rounded cards with continuous borders.
function Card({ x, y, w = 34, h = 20, tone = 'plain' }: { x: number; y: number; w?: number; h?: number; tone?: 'plain' | 'accent' | 'warm' }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={2} fill="white" stroke={tone === 'accent' ? COLORS.accent : tone === 'warm' ? COLORS.warm : COLORS.line} strokeWidth={1} />
      {tone !== 'plain' && (
        <rect x={x + 3} y={y + 3} width={4} height={4} rx={1} fill={tone === 'accent' ? COLORS.accent : COLORS.warm} />
      )}
    </g>
  );
}

const DIAGRAMS: Record<number, React.ReactNode> = {
  1: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      <Card x={43} y={32} tone="accent" />
      <rect x={57.5} y={25.5} width={5} height={5} rx={0.5} fill={COLORS.accent} />
    </svg>
  ),
  2: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      <Card x={43} y={12} tone="accent" />
      <line x1={60} y1={32} x2={60} y2={50} stroke={COLORS.accent} strokeWidth={1.75} />
      <path d={`M 57 47 L 60 52 L 63 47 Z`} fill={COLORS.accent} />
      <Card x={43} y={52} />
    </svg>
  ),
  3: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      <Card x={28} y={10} w={64} h={64} tone="accent" />
      <rect x={36} y={29} width={42} height={6} rx={2} fill={COLORS.trace} opacity={0.6} />
      <line x1={36} y1={42} x2={84} y2={42} stroke={COLORS.line} strokeWidth={2} />
      <rect x={36} y={49} width={32} height={6} rx={2} fill={COLORS.trace} opacity={0.6} />
      <line x1={36} y1={62} x2={78} y2={62} stroke={COLORS.line} strokeWidth={2} />
    </svg>
  ),
  4: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      <Card x={43} y={10} tone="accent" />
      <line x1={60} y1={30} x2={60} y2={52} stroke={COLORS.line} strokeWidth={1.75} strokeDasharray="3 3" />
      <rect x={53} y={34} width={14} height={14} rx={2} fill="white" stroke="#FCA5A5" strokeWidth={1} />
      <line x1={57} y1={38} x2={63} y2={44} stroke="#EF4444" strokeWidth={1.5} strokeLinecap="round" />
      <line x1={63} y1={38} x2={57} y2={44} stroke="#EF4444" strokeWidth={1.5} strokeLinecap="round" />
      <Card x={43} y={54} />
    </svg>
  ),
  5: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      {/* map tier: plaques with corner seals → glyph tier: bare seals */}
      <Card x={12} y={14} w={40} h={15} />
      <rect x={9.5} y={11.5} width={9} height={9} rx={2} fill="#D64533" />
      <text x={14} y={18.4} textAnchor="middle" className="diagram-badge" fontWeight={700} fill="white">✕</text>
      <Card x={12} y={35} w={40} h={15} />
      <rect x={9.5} y={32.5} width={9} height={9} rx={2} fill={COLORS.accent} />
      <text x={14} y={39.4} textAnchor="middle" className="diagram-badge" fontWeight={700} fill="white">⚖</text>
      <Card x={12} y={56} w={40} h={15} />
      <rect x={9.5} y={53.5} width={9} height={9} rx={2} fill="#C9A227" />
      <text x={14} y={60.4} textAnchor="middle" className="diagram-badge" fontWeight={700} fill="white">?</text>
      <path d="M 62 42 L 74 42" stroke={COLORS.inkMuted} strokeWidth={1.2} />
      <path d="M 71.5 39.5 L 76 42 L 71.5 44.5 Z" fill={COLORS.inkMuted} />
      <rect x={86} y={14} width={13} height={13} rx={2} fill="#D64533" />
      <line x1={92.5} y1={27} x2={92.5} y2={35} stroke={COLORS.accent} strokeWidth={1.4} />
      <rect x={86} y={35} width={13} height={13} rx={2} fill={COLORS.accent} />
      <line x1={92.5} y1={48} x2={92.5} y2={56} stroke={COLORS.accent} strokeWidth={1.4} />
      <rect x={86} y={56} width={13} height={13} rx={2} fill="#C9A227" />
    </svg>
  ),
  7: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      {/* a Markdown node (amber) wired solid + a reference arriving dashed from the side */}
      <rect x={14} y={12} width={30} height={22} rx={2} fill="#FEF3C7" stroke="#F59E0B" strokeWidth={0.8} />
      <line x1={29} y1={34} x2={29} y2={50} stroke={COLORS.accent} strokeWidth={1.75} />
      <path d="M 26 47 L 29 52 L 32 47 Z" fill={COLORS.accent} />
      <Card x={12} y={52} tone="accent" />
      <path d="M 100 22 C 80 22, 70 55, 50 60" stroke={COLORS.accent} strokeWidth={1.75} fill="none" strokeDasharray="5 3" />
      <path d="M 52 57 L 47 61 L 52 64 Z" fill={COLORS.accent} />
      <Card x={82} y={12} />
    </svg>
  ),
  9: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      <Card x={43} y={10} tone="accent" />
      <line x1={60} y1={30} x2={60} y2={48} stroke={COLORS.accent} strokeWidth={1.75} />
      <path d="M 57 45 L 60 50 L 63 45 Z" fill={COLORS.accent} />
      <Card x={43} y={50} />
      <circle cx={75} cy={53} r={4} fill="#F59E0B" />
      <path d="M 73.5 53 a 1.5 1.5 0 1 1 3 0" stroke="white" strokeWidth={0.9} fill="none" />
      <text x={60} y={80} textAnchor="middle" className="diagram-caption" fill={COLORS.inkMuted} fontFamily="JetBrains Mono Variable, monospace">v2/2 · replay</text>
    </svg>
  ),
  6: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      {/* palette strip + a Markdown node and an image card */}
      <rect x={8} y={18} width={14} height={48} rx={2} fill="white" stroke={COLORS.line} strokeWidth={1} />
      <circle cx={15} cy={27} r={3} fill={COLORS.accent} opacity={0.7} />
      <rect x={12} y={37} width={6} height={6} rx={2} fill="#F59E0B" opacity={0.8} />
      <rect x={12} y={49} width={6} height={6} rx={2} fill={COLORS.inkMuted} opacity={0.5} />
      <rect x={38} y={14} width={32} height={24} rx={2} fill="#FEF3C7" stroke="#F59E0B" strokeWidth={0.8} />
      <rect x={80} y={14} width={32} height={24} rx={2} fill="white" stroke={COLORS.line} strokeWidth={1} />
      <circle cx={88} cy={22} r={3} fill={COLORS.line} />
      <path d="M 82 34 L 92 26 L 100 32 L 108 24" stroke={COLORS.inkMuted} strokeWidth={1.2} fill="none" />
      <text x={72} y={62} textAnchor="middle" className="diagram-caption" fill={COLORS.inkMuted} fontFamily="JetBrains Mono Variable, monospace">⌘V paste anything</text>
    </svg>
  ),
  8: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      {/* selection box around three cards, fan-in to one */}
      <rect x={8} y={8} width={70} height={52} rx={2} fill={COLORS.accent} opacity={0.06} stroke={COLORS.accent} strokeWidth={0.8} strokeDasharray="3 2" />
      <Card x={14} y={14} w={26} h={16} />
      <Card x={46} y={14} w={26} h={16} />
      <Card x={30} y={38} w={26} h={16} />
      <path d="M 40 46 C 60 50, 70 50, 84 48" stroke={COLORS.accent} strokeWidth={1.4} fill="none" />
      <path d="M 59 30 C 70 36, 76 42, 84 46" stroke={COLORS.accent} strokeWidth={1.4} fill="none" />
      <path d="M 43 22 C 66 24, 76 38, 84 44" stroke={COLORS.accent} strokeWidth={1.4} fill="none" />
      <Card x={84} y={40} w={28} h={18} tone="accent" />
    </svg>
  ),
  10: (
    <svg viewBox="0 0 120 84" className="w-full h-full">
      {/* Canvas → portable canvas file. */}
      <Card x={10} y={18} w={30} h={17} tone="accent" />
      <line x1={25} y1={35} x2={25} y2={48} stroke={COLORS.accent} strokeWidth={1.5} />
      <path d="M 22.5 45.5 L 25 50 L 27.5 45.5 Z" fill={COLORS.accent} />
      <Card x={10} y={50} w={30} h={17} />
      <path d="M 46 42 L 60 42" stroke={COLORS.inkMuted} strokeWidth={1.2} />
      <path d="M 57.5 39.5 L 62 42 L 57.5 44.5 Z" fill={COLORS.inkMuted} />
      <path d="M 72 16 H 98 L 110 28 V 64 H 72 Z" fill="white" stroke={COLORS.line} strokeWidth={1} />
      <path d="M 98 16 V 28 H 110" fill="none" stroke={COLORS.line} strokeWidth={1} />
      <line x1={78} y1={37} x2={103} y2={37} stroke={COLORS.accent} strokeWidth={1.4} />
      <line x1={78} y1={44} x2={100} y2={44} stroke={COLORS.line} strokeWidth={1.2} />
      <line x1={78} y1={51} x2={96} y2={51} stroke={COLORS.line} strokeWidth={1.2} />
      <text x={60} y={78} textAnchor="middle" className="diagram-caption" fill={COLORS.inkMuted} fontFamily="JetBrains Mono Variable, monospace">.html / .json</text>
    </svg>
  ),
};

// Gesture-heavy concepts show the real product moving; structural concepts
// keep their diagrams. GIFs load lazily, per UI language, from /tutorial/.
const GIF_STEPS: Record<number, string> = { 4: 'prune', 5: 'map', 6: 'reading', 7: 'ref' };

export default function Tutorial() {
  const open = useUiStore((s) => s.tutorialOpen);
  const setOpen = useUiStore((s) => s.setTutorialOpen);
  const layerRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({ open, refs: [layerRef], onDismiss: () => setOpen(false), modal: true });
  const t = useT();
  const lang = useI18n((st) => st.lang);
  const [page, setPage] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const pageTitle = useId();
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = 0; }, [page, open]);

  // Slides: 2-3 concepts each, grouped by theme (not a feature list)
  const SLIDES: { label: string; steps: number[] }[] = [
    { label: t('tutorial.pg1'), steps: [1, 2, 3] },
    { label: t('tutorial.pg2'), steps: [4, 5] },
    { label: t('tutorial.pg3'), steps: [6, 7] },
    { label: t('tutorial.pg4'), steps: [8, 9, 10] },
  ];
  const last = page === SLIDES.length - 1;

  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setPage(0);
  }

  if (!open) return null;
  const slide = SLIDES[page];

  return (
    <div
      data-scrim="viewport" data-scrim-light="neutral" className="fixed inset-0 z-[95] flex items-center justify-center animate-fade-in p-6"
    >
      <div
        ref={layerRef} role="dialog" aria-modal="true" data-dialog-layout="split" aria-label={t('tutorial.title')} tabIndex={-1}
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'ArrowRight') { e.preventDefault(); setPage((p) => Math.min(p + 1, SLIDES.length - 1)); }
          if (e.key === 'ArrowLeft') { e.preventDefault(); setPage((p) => Math.max(p - 1, 0)); }
        }}
        className="bg-card border border-line rounded-overlay w-[min(980px,100%)] h-[660px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-related px-surface-inset pt-5 pb-1 shrink-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-control-gap min-w-0">
            <h2 className="text-section font-semibold text-ink">{t('tutorial.title')}</h2>
            <p className="text-control text-ink-faint">{t('tutorial.subtitle')}</p>
          </div>
          <button aria-label={t('common.close')} onClick={() => setOpen(false)} data-button="quiet" data-icon-only className="-my-0.5">
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <div ref={body} data-dialog-body tabIndex={0} role="region" data-cursor="neutral" aria-labelledby={pageTitle}
          className="@container px-surface-inset pt-3 pb-1">
          <p id={pageTitle} aria-live="polite" className="text-control font-semibold text-accent mb-3 uppercase tracking-wider">{slide.label}</p>
          <div className={`grid gap-4 ${slide.steps.length === 3 ? 'grid-cols-3 @max-[660px]:grid-cols-1' : 'grid-cols-2 @max-[440px]:grid-cols-1'}`}>
            {slide.steps.map((n) => (
              <div key={n} className="bg-surface border border-line/70 rounded-content p-4 flex flex-col animate-fade-in">
                <div data-tutorial-diagram data-type-surface="tutorial-diagram" className="w-full aspect-[120/72] bg-card rounded-content border border-line/60 mb-3 overflow-hidden">
                  {GIF_STEPS[n]
                    ? <img src={`${import.meta.env.BASE_URL}tutorial/${GIF_STEPS[n]}-${lang}.gif`} loading="lazy" alt="" className="w-full h-full object-cover" />
                    : DIAGRAMS[n]}
                </div>
                <h3 className="text-title font-semibold text-ink">{t(`tutorial.step${n}.title` as Parameters<typeof t>[0])}</h3>
                <p className="text-control text-ink-muted mt-1.5">{t(`tutorial.step${n}.desc` as Parameters<typeof t>[0])}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 py-2.5 border-t border-line/60 shrink-0 flex flex-wrap gap-x-4 gap-y-1 text-control text-ink-faint font-mono">
            <span>{t('shortcut.panKeys')} {t('shortcut.pan')}</span>
            <span>{t('shortcut.marqueeKeys')} {t('shortcut.marquee')}</span>
            <span>{'\u2318'}F {t('shortcut.search')}</span>
            <span>Space {t('shortcut.collapse')}</span>
            <span>R {t('shortcut.regenerate')}</span>
            <span>{'\u2191\u2193\u2190\u2192'} {t('shortcut.navigate')}</span>
            <span>{'\u2318'}Z/{'\u21E7'}{'\u2318'}Z {t('shortcut.undo')}</span>
            <span>Del {t('shortcut.delete')}</span>
            <span>Esc {t('shortcut.escape')}</span>
          </div>
        </div>

        <div data-tutorial-pager className="px-surface-inset py-4 flex flex-wrap items-center justify-between gap-control-gap">
          <button
            onClick={() => setPage((p) => Math.max(p - 1, 0))}
            aria-label={t('tutorial.previousPage')}
            disabled={page === 0}
            data-button="secondary" data-icon-only className="when-unavailable"
          >
            <ChevronLeft size={16} strokeWidth={1.75} />
          </button>
          <div className="flex flex-wrap items-center gap-control-gap">
            {SLIDES.map((_, i) => (
              <button
                key={i}
                onClick={() => setPage(i)}
                data-button="quiet" data-icon-only
                aria-label={fmt(t('tutorial.goToPage'), { n: i + 1 })} aria-current={i === page ? 'page' : undefined}
              >
                <span aria-hidden className={`h-2 rounded-full ${i === page ? 'w-6 bg-accent' : 'w-2 bg-line-strong'}`} />
              </button>
            ))}
          </div>
          {last ? (
            <button
              onClick={() => setOpen(false)}
              data-button="primary"
            >
              {t('tutorial.close')}
            </button>
          ) : (
            <button
              onClick={() => setPage((p) => p + 1)}
              aria-label={t('tutorial.nextPage')}
              data-button="secondary" data-icon-only
            >
              <ChevronRight size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>

      </div>
    </div>
  );
}
