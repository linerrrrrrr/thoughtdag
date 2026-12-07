import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { fmt, useT } from '../../i18n';
import { designRuleKnots, designRuleValue, edgePlateau, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import './CanvasTypographyCurve.css';

const minZoom = 4, maxZoom = 200;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const rounded = (n: number, digits: number) => Number(n.toFixed(digits));

interface Props {
  rule: DesignRule;
  context: RuleContext;
  zoom: number;
  onZoom: (percent: number) => void;
}

export default function CanvasTypographyCurve({ rule, context, zoom, onZoom }: Props) {
  const t = useT();
  const { settings, tokens, width: exampleWidth, height: exampleHeight, pair, resolve } = context;
  const points = useMemo(() => {
    const base = { tokens, width: exampleWidth, height: exampleHeight, settings, pair, resolve, zoom: 1 };
    const stops = new Set(designRuleKnots(rule, base));
    for (let percent = minZoom; percent <= maxZoom; percent += 2) stops.add(percent / 100);
    return [...stops].filter(z => z >= minZoom / 100 && z <= maxZoom / 100).sort((a, b) => a - b)
      .map(z => [z * 100, designRuleValue(rule.id, { ...base, zoom: z })]);
  }, [rule, tokens, exampleWidth, exampleHeight, settings, pair, resolve]);
  const title = useId(), hint = useId();
  const svg = useRef<SVGSVGElement>(null);
  const [{ width, height }, setSize] = useState({ width: 300, height: 160 });
  useLayoutEffect(() => {
    const element = svg.current!;
    const resize = () => setSize({ width: Math.max(1, element.clientWidth), height: Math.max(1, element.clientHeight) });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const values = points.map(([, value]) => value);
  const largest = Math.max(1, ...values), smallest = Math.min(0, ...values);
  const roughStep = (largest - smallest) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = magnitude * ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= roughStep) ?? 10);
  const lower = Math.floor(smallest / step) * step;
  const upper = Math.max(step, Math.ceil(largest / step) * step);
  const ticks = Array.from({ length: Math.round((upper - lower) / step) + 1 }, (_, i) => lower + i * step);
  const labelWidth = Math.max(String(Math.round(lower)).length, String(Math.round(upper)).length);
  const plot = { left: Math.max(29, labelWidth * 8 + 10), right: width - 23, top: 17, bottom: height - 41 };
  const plotX = (z: number) => plot.left + (z - minZoom) / (maxZoom - minZoom) * (plot.right - plot.left);
  const plotY = (size: number) => plot.bottom - (size - lower) / (upper - lower) * (plot.bottom - plot.top);
  const threshold = edgePlateau(rule, context);
  const regularTicks = [minZoom, 50, 100, 150, maxZoom];
  const zoomTicks = threshold ? [...regularTicks.filter(n => Math.abs(plotX(n) - plotX(threshold.percent)) >= 34), threshold.percent].sort((a, b) => a - b) : regularTicks;
  const drag = useRef<number | null>(null);
  const screenSize = (size: number) => rounded(size, 2);
  function point(event: PointerEvent<SVGElement>) {
    const rect = svg.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height };
  }
  function scrub(x: number) {
    const percent = minZoom + (x - plot.left) / (plot.right - plot.left) * (maxZoom - minZoom);
    onZoom(clamp(Math.round(percent), minZoom, maxZoom));
  }
  function start(event: PointerEvent<SVGElement>) {
    if (event.button !== 0 || drag.current !== null) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    drag.current = event.pointerId;
    svg.current!.setPointerCapture(event.pointerId);
    scrub(point(event).x);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (drag.current === event.pointerId) scrub(point(event).x);
  }
  function stop(event: PointerEvent<SVGSVGElement>) {
    if (drag.current !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function key(event: KeyboardEvent<SVGElement>) {
    const next = { ArrowRight: zoom + 1, ArrowUp: zoom + 1, ArrowLeft: zoom - 1, ArrowDown: zoom - 1,
      Home: minZoom, End: maxZoom }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onZoom(clamp(next, minZoom, maxZoom));
  }
  return <figure className="canvas-type-curve" aria-labelledby={title} data-canvas-typography-curve>
    <figcaption className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span id={title} className="text-control font-medium">{t('canvasType.functionPlot')}</span>
      <span className="text-meta text-ink-muted">{t(rule.sample === 'text' ? 'canvasType.curveY' : 'canvasType.dimensionY')}</span>
    </figcaption>
    <svg ref={svg} viewBox={`0 0 ${width} ${height}`} data-canvas-type-chart data-cursor="neutral" role="group"
      aria-labelledby={title} aria-describedby={hint} onPointerMove={move}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
      <desc id={hint}>{t('canvasType.scrubHint')}</desc>
      <g className="curve-grid" aria-hidden="true">
        {ticks.map(n => <g key={n}>
          <line x1={plot.left} x2={plot.right} y1={plotY(n)} y2={plotY(n)} />
          <text x={plot.left - 5} y={plotY(n)} textAnchor="end" dominantBaseline="central">{screenSize(n)}</text>
        </g>)}
        {zoomTicks.map(n => <text key={n} x={plotX(n)} y={height - 23} textAnchor="middle"
          data-curve-knot={n === threshold?.percent || undefined}>{n}%</text>)}
        <text x={(plot.left + plot.right) / 2} y={height - 5} textAnchor="middle">{t('canvasType.axisZoom')}</text>
      </g>
      <g className="curve-data" aria-hidden="true">
        <polyline data-series={rule.id}
          points={points.map(([percent, value]) => `${rounded(plotX(percent), 2)},${rounded(plotY(value), 2)}`).join(' ')} />
        <line className="curve-guide" x1={plotX(zoom)} x2={plotX(zoom)} y1={plot.top} y2={plot.bottom} />
        {threshold && <circle className="curve-knot" cx={plotX(threshold.percent)} cy={plotY(threshold.size)} r="3.5" />}
        <circle data-series={rule.id} cx={plotX(zoom)} cy={plotY(designRuleValue(rule.id, context))} r={4} />
      </g>
      <rect x={plot.left - 8} y={plot.top - 8} width={Math.max(1, plot.right - plot.left + 16)} height={plot.bottom - plot.top + 18}
        className="curve-scrubber" data-cursor="resize-width" tabIndex={0} role="slider" aria-orientation="horizontal"
        aria-label={t('canvasType.previewZoom')} aria-valuemin={minZoom} aria-valuemax={maxZoom}
        aria-valuenow={zoom} aria-valuetext={`${zoom}%`} aria-describedby={hint} data-canvas-type-scrubber
        onPointerDown={start} onKeyDown={key} />
    </svg>
    <dl className="canvas-type-curve-legend" data-plateau={threshold?.side}>
      {threshold ? <div>
        <dt>{fmt(t(`canvasType.plateau.${threshold.side}`), { zoom: threshold.percent })}</dt>
        <dd><b>{screenSize(threshold.size)} px</b></dd>
      </div> : <div data-series={rule.id} data-current-rule>
        <dt><i aria-hidden="true" />{t(rule.sample === 'rowGap' || rule.sample === 'columnGap' ? 'canvasType.visibleGap' : 'canvasType.currentValue')}</dt>
        <dd><b>{screenSize(designRuleValue(rule.id, context))} px</b></dd>
      </div>}
    </dl>
  </figure>;
}
