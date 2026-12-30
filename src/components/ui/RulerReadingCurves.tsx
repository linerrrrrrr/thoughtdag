import { useRef, useState } from 'react';
import { useT } from '../../i18n';
import { curveLimits, type RulerCurveKey, type RulerDesign } from '../../lib/ruler-design';
import { bandPaint, coveredInk, inkProgress, readingInk, referenceReadingBand } from '../../lib/ruler-gradient';
import './RulerReadingCurves.css';

const keys: RulerCurveKey[] = ['bandTop', 'bandBottom', 'inkStart', 'inkEnd'];
const percent = (v: number) => 100 * v + '%';
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

function plot(value: (x: number) => number) {
  return Array.from({ length: 241 }, (_, i) =>
    (i ? 'L' : 'M') + i + ' ' + (100 - value(i / 240) * 100).toFixed(2)).join('');
}

function profile(d: RulerDesign, dark: boolean) {
  const band = referenceReadingBand(d);
  const slant = d.method === 'slant';
  const colors = dark ? band.dark : band.light;
  const strength = (x: number) => colors.strength * band.depth(x);
  const ink = (x: number) => inkProgress(d, band.depth(x));
  const core = d.maxLength / band.length;
  const inset = (1 - core) / 2;

  function position(key: RulerCurveKey) {
    const v = d[key] / 100;
    if (key === 'bandTop' || key === 'bandBottom') return inset + core * v;
    const side = (x: number) => key === 'inkStart' ? x : 1 - x;
    let lo = 0, hi = .5;
    for (let i = 0; i < 18; i++) {
      const x = (lo + hi) / 2;
      if (band.depth(side(x)) < v) lo = x;
      else hi = x;
    }
    return side((lo + hi) / 2);
  }

  function fromX(key: RulerCurveKey, x: number) {
    if (key === 'bandTop' || key === 'bandBottom') return (x - inset) / core * 100;
    return band.depth(key === 'inkStart' ? clamp(x, 0, .5) : clamp(x, .5, 1)) * 100;
  }

  function tick(x: number) {
    if (!slant) return { color: readingInk(d, band.depth(x), dark) || 'var(--ruler-base-ink)' };
    const cut = percent(ink(x));
    return { backgroundImage: 'linear-gradient(' + (x < .5 ? '249' : '69') + 'deg, ' + coveredInk(d, dark) + ' ' + cut +
      ', var(--ruler-base-ink) ' + cut + ')', color: 'transparent' };
  }

  // Keep each handle reachable even when the two curves coincide. A short
  // horizontal leader preserves the exact point being adjusted.
  const handles = keys.map(key => {
    const x = position(key);
    const isBand = key === 'bandTop' || key === 'bandBottom';
    const left = key === 'bandTop' || key === 'inkStart';
    const y = isBand ? strength(x) : ink(x);
    const pin = left ? clamp(x, .025, .472) : clamp(x, .528, .975);
    return { key, isBand, x, y, pin, left };
  });
  for (const mark of handles.slice(2)) {
    const blue = handles[mark.left ? 0 : 1];
    const gap = Math.sqrt(Math.max(0, .056 ** 2 - (.45 * (blue.y - mark.y)) ** 2));
    if (Math.abs(blue.pin - mark.pin) < gap) mark.pin = blue.pin + (mark.left ? -gap : gap);
  }

  const across = (gradient: string) => gradient.replace('180deg', '90deg').replace('159deg', '69deg');
  const paint = { backgroundImage: bandPaint(colors, 2, true), maskImage: across(band.mask) };
  return { strength, ink, handles, fromX, paint, tick };
}

export function RulerReadingCurves({ design: d, dark, onChange }: {
  design: RulerDesign; dark: boolean; onChange: (changes: Partial<RulerDesign>) => void;
}) {
  const t = useT();
  const drag = useRef<{ id: number; start: number; width: number; x: number; bias: number } | null>(null);
  const [active, setActive] = useState<RulerCurveKey>();
  const [moving, setMoving] = useState<RulerCurveKey>();
  const chart = profile(d, dark);
  const label = moving ?? active;
  const curveLabel = (key: RulerCurveKey) => t(`overviewRuler.${key}`);
  const band = plot(chart.strength);
  return <div className="ruler-curves text-meta" data-ruler-curves>
    <div className="ruler-curves-legend">
      <span data-series="band">{t('overviewRuler.curveBand')}</span>
      <span data-series="ink">{t('overviewRuler.method')}</span>
      <span className="text-ink-muted">{label ? curveLabel(label) + ' ' + d[label] + '%' : t('overviewRuler.curveHint')}</span>
    </div>
    <div className="ruler-curves-grid">
      <div className="ruler-curves-y text-ink-muted" aria-hidden="true"><span>100%</span><span>50%</span><span>0</span></div>
      <div className="ruler-curves-plot">
        <svg viewBox="0 0 240 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 0H240M0 100H240" stroke="var(--color-divider)" />
          <path d="M0 50H240M120 0V100" stroke="var(--color-divider)" strokeDasharray="3 4" />
          <path d={band + 'L240 100H0Z'} data-series="band" fill="currentColor" fillOpacity=".07" />
          <path d={band} data-series="band" data-ruler-function="band" />
          <path d={plot(chart.ink)} data-series="ink" data-ruler-function="ink" />
          {chart.handles.map(({ key, x, pin, y, isBand }) => x !== pin &&
            <line key={key} x1={240 * x} x2={240 * pin} y1={100 * (1 - y)} y2={100 * (1 - y)}
              stroke="currentColor" data-series={isBand ? 'band' : 'ink'} vectorEffect="non-scaling-stroke" />)}
        </svg>
        {chart.handles.map(({ key, x, pin, y, isBand }) => {
          const [min, max] = curveLimits(key, d);
          const update = (n: number) => {
            const v = clamp(Math.round(n), min, max);
            if (v !== d[key]) onChange({ [key]: v });
          };
          return <div key={key} data-curve-handle={key} data-series={isBand ? 'band' : 'ink'}
            data-cursor={moving === key ? 'dragging' : 'resize-width'}
            style={{ left: percent(pin), top: percent(1 - y) }} role="slider" tabIndex={0}
            aria-label={curveLabel(key)} aria-valuemin={min} aria-valuemax={max}
            aria-valuenow={d[key]} aria-valuetext={d[key] + '%'}
            onFocus={() => setActive(key)} onBlur={() => setActive(undefined)}
            onPointerEnter={() => setActive(key)}
            onPointerLeave={e => { if (e.currentTarget !== document.activeElement) setActive(undefined); }}
            onPointerDown={e => {
              if (e.button || drag.current) return;
              e.stopPropagation();
              const el = e.currentTarget;
              el.setPointerCapture(e.pointerId);
              drag.current = { id: e.pointerId, start: e.clientX, x, bias: d[key] - chart.fromX(key, x),
                width: el.parentElement!.getBoundingClientRect().width };
              setMoving(key);
            }}
            onPointerMove={e => {
              const ref = drag.current;
              if (ref?.id !== e.pointerId || !ref.width) return;
              update(ref.bias + chart.fromX(key, ref.x + (e.clientX - ref.start) / ref.width));
            }}
            onLostPointerCapture={() => { drag.current = null; setMoving(undefined); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              const step = (e.shiftKey ? 5 : 1) * (key === 'inkEnd' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? -1 : 1);
              const next = e.key === 'Home' ? min : e.key === 'End' ? max
                : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? d[key] + step
                : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? d[key] - step : undefined;
              if (next === undefined) return;
              e.preventDefault();
              e.stopPropagation();
              update(next);
            }} />;
        })}
      </div>
      <div className="ruler-curves-swatch" data-dark={dark || undefined} data-solid={d.solid || undefined}
        aria-hidden="true">
        <div className="ruler-curves-fill" style={chart.paint} />
        {Array.from({ length: 13 }, (_, i) => <span key={i} style={chart.tick((i + .5) / 13)}>
          {i === 1 ? '03' : i === 6 ? '04' : i === 11 ? '05' : null}
        </span>)}
      </div>
      <div className="ruler-curves-x text-ink-muted" aria-hidden="true">
        <span>{t('overviewRuler.curveTop')}</span><span>{t('overviewRuler.curveMiddle')}</span><span>{t('overviewRuler.curveBottom')}</span>
      </div>
    </div>
  </div>;
}
