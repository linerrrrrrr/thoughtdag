import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { fmt, useT } from '../../i18n';
import { designRuleById, designRuleKnots, designRuleValue, edgePlateau, type DesignRule, type RuleContext } from '../../lib/design-rule-catalog';
import { CANVAS_TYPE_LIMITS, type CanvasTypography } from '../../lib/canvas-typography';
import './CanvasTypographyCurve.css';

type Field = keyof CanvasTypography;
type Target = Field | 'zoom';

const minZoom = 4, maxZoom = 200;
const anchors = { bodySize: 100, bodyExponent: 50, summaryExponent: 200 } as const;
const seriesLabels = {
  body: 'canvasType.curveBody', summary: 'canvasType.curveSummary', compact: 'canvasType.curveCompact',
} as const;
const readingIds = ['body', 'summary', 'compact'] as const;
const fields: Field[] = ['bodyExponent', 'bodySize', 'summaryExponent'];
const roleFor = (field: Field) => field === 'summaryExponent' ? 'summary' : 'body';
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const rounded = (n: number, digits: number) => Number(n.toFixed(digits));

interface Props {
  rule: DesignRule;
  context: RuleContext;
  zoom: number;
  onChange: (field: Field, value: number) => void;
  onSelectRule: (id: string) => void;
  onZoom: (percent: number) => void;
}

export default function CanvasTypographyCurve({ rule, context, zoom, onChange, onSelectRule, onZoom }: Props) {
  const t = useT();
  const { settings, tokens, width: exampleWidth, height: exampleHeight, pair } = context;
  const reading = readingIds.some(id => id === rule.id);
  const lines = useMemo(() => {
    const requested = reading ? readingIds.map(designRuleById) : [rule];
    const base: RuleContext = { tokens, width: exampleWidth, height: exampleHeight, settings, pair, zoom: 1 };
    return requested.map(item => {
      const stops = new Set(designRuleKnots(item, base));
      for (let percent = minZoom; percent <= maxZoom; percent += 2) stops.add(percent / 100);
      const points = [...stops].filter(z => z >= minZoom / 100 && z <= maxZoom / 100)
        .sort((a, b) => a - b).map(z => [z * 100, item.evaluate({ ...base, zoom: z })]);
      return { item, points };
    });
  }, [reading, rule, tokens, exampleWidth, exampleHeight, settings, pair]);
  const title = useId(), hint = useId();
  const svg = useRef<SVGSVGElement>(null);
  const [focused, setFocused] = useState<Field | null>(null);
  const [hovered, setHovered] = useState<Field | null>(null);
  const [{ width, height }, setSize] = useState({ width: 300, height: 160 });
  useLayoutEffect(() => {
    const element = svg.current!;
    const resize = () => setSize({ width: Math.max(1, element.clientWidth), height: Math.max(1, element.clientHeight) });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const values = lines.flatMap(line => line.points.map(([, value]) => value));
  const largest = Math.max(1, ...values), smallest = Math.min(0, ...values);
  const roughStep = (largest - smallest) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const typeMaximum = sizeAtAnchor('bodySize', CANVAS_TYPE_LIMITS.bodySize.max);
  const step = reading ? typeMaximum / 4 : magnitude * ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= roughStep) ?? 10);
  const lower = Math.floor(smallest / step) * step;
  const upper = Math.max(step, Math.ceil((reading ? Math.max(typeMaximum, largest) : largest) / step) * step);
  const ticks = Array.from({ length: Math.round((upper - lower) / step) + 1 }, (_, i) => lower + i * step);
  const labelWidth = Math.max(String(Math.round(lower)).length, String(Math.round(upper)).length);
  const plot = { left: Math.max(29, labelWidth * 8 + 10), right: width - 23, top: 17, bottom: height - 41 };
  const plotX = (z: number) => plot.left + (z - minZoom) / (maxZoom - minZoom) * (plot.right - plot.left);
  const plotY = (size: number) => plot.bottom - (size - lower) / (upper - lower) * (plot.bottom - plot.top);
  const threshold = edgePlateau(rule, context);
  const regularTicks = [minZoom, 50, 100, 150, maxZoom];
  const zoomTicks = threshold ? [...regularTicks.filter(n => Math.abs(plotX(n) - plotX(threshold.percent)) >= 34), threshold.percent].sort((a, b) => a - b) : regularTicks;
  const drag = useRef<{ pointerId: number; target: Target; offsetY: number } | null>(null);
  const screenSize = (size: number) => rounded(size, 2);
  function sizeAtAnchor(field: Field, value = settings[field]) {
    return designRuleValue(roleFor(field), { ...context, zoom: anchors[field] / 100, settings: { ...settings, [field]: value } });
  }
  const bounds = (field: Field): [number, number] => {
    const { min, max } = CANVAS_TYPE_LIMITS[field];
    const first = sizeAtAnchor(field, min), last = sizeAtAnchor(field, max);
    return [Math.min(first, last), Math.max(first, last)];
  };
  function changeField(field: Field, value: number) {
    const { min, max, step } = CANVAS_TYPE_LIMITS[field];
    const next = clamp(rounded(min + Math.round((value - min) / step) * step, 2), min, max);
    if (next !== settings[field]) onChange(field, next);
  }
  function changeSize(field: Field, size: number) {
    const { min, max, step } = CANVAS_TYPE_LIMITS[field];
    let nearest: number = min;
    let distance = Infinity;
    for (let i = 0; i <= Math.round((max - min) / step); i++) {
      const candidate = rounded(min + i * step, 2);
      const delta = Math.abs(sizeAtAnchor(field, candidate) - size);
      if (delta < distance) { nearest = candidate; distance = delta; }
    }
    changeField(field, nearest);
  }
  function point(event: PointerEvent<SVGElement>) {
    const rect = svg.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height };
  }
  function scrub(x: number) {
    const percent = minZoom + (x - plot.left) / (plot.right - plot.left) * (maxZoom - minZoom);
    onZoom(clamp(Math.round(percent), minZoom, maxZoom));
  }
  function start(event: PointerEvent<SVGElement>, target: Target) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const pos = point(event);
    const offsetY = target === 'zoom' ? 0 : pos.y - plotY(sizeAtAnchor(target));
    drag.current = { pointerId: event.pointerId, target, offsetY };
    svg.current!.setPointerCapture(event.pointerId);
    if (target === 'zoom') scrub(pos.x);
    else {
      onSelectRule(roleFor(target));
      onZoom(anchors[target]);
    }
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const pos = point(event);
    if (active.target === 'zoom') scrub(pos.x);
    else changeSize(active.target, lower + (plot.bottom - pos.y + active.offsetY) * (upper - lower) / (plot.bottom - plot.top));
  }
  function stop(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function key(event: KeyboardEvent<SVGElement>, target: Target) {
    const direction = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!direction && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    event.stopPropagation();
    setHovered(null);
    if (target === 'zoom') {
      onZoom(clamp(direction ? zoom + direction : event.key === 'Home' ? minZoom : maxZoom, minZoom, maxZoom));
    } else {
      onSelectRule(roleFor(target));
      onZoom(anchors[target]);
      if (direction) {
        const { min, max, step } = CANVAS_TYPE_LIMITS[target];
        const slope = Math.sign(sizeAtAnchor(target, max) - sizeAtAnchor(target, min));
        changeField(target, settings[target] + direction * step * slope);
      } else {
        const [min, max] = bounds(target);
        changeSize(target, event.key === 'Home' ? min : max);
      }
    }
  }
  const highlighted = reading ? hovered ?? focused : null;
  const valueLabel = highlighted && `${screenSize(sizeAtAnchor(highlighted))} px`;
  return <figure className="canvas-type-curve" aria-labelledby={title} data-canvas-typography-curve>
    <figcaption className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span id={title} className="text-control font-medium">{t(reading ? 'canvasType.curveTitle' : 'canvasType.functionPlot')}</span>
      <span className="text-meta text-ink-muted">{t(reading || rule.sample === 'text' ? 'canvasType.curveY' : 'canvasType.dimensionY')}</span>
    </figcaption>
    <svg ref={svg} viewBox={`0 0 ${width} ${height}`} data-canvas-type-chart data-cursor="neutral" role="group"
      aria-labelledby={title} aria-describedby={hint} onPointerMove={move}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
      <desc id={hint}>{t(reading ? 'canvasType.curveHint' : 'canvasType.scrubHint')}</desc>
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
        {lines.map(({ item, points }) => <polyline key={item.id} data-series={item.id}
          points={points.map(([percent, value]) => `${rounded(plotX(percent), 2)},${rounded(plotY(value), 2)}`).join(' ')} />)}
        <line className="curve-guide" x1={plotX(zoom)} x2={plotX(zoom)} y1={plot.top} y2={plot.bottom} />
        {threshold && <circle className="curve-knot" cx={plotX(threshold.percent)} cy={plotY(threshold.size)} r="3.5" />}
        {lines.map(({ item }) => <circle key={item.id} data-series={item.id}
          cx={plotX(zoom)} cy={plotY(item.evaluate(context))} r={item.id === rule.id ? 4 : 2.5} />)}
      </g>
      <rect x={plot.left - 8} y={plot.top - 8} width={Math.max(1, plot.right - plot.left + 16)} height={plot.bottom - plot.top + 18}
        className="curve-scrubber" data-cursor="resize-width" tabIndex={0} role="slider" aria-orientation="horizontal"
        aria-label={t('canvasType.previewZoom')} aria-valuemin={minZoom} aria-valuemax={maxZoom}
        aria-valuenow={zoom} aria-valuetext={`${zoom}%`} aria-describedby={hint} data-canvas-type-scrubber
        onPointerDown={event => start(event, 'zoom')} onKeyDown={event => key(event, 'zoom')} />
      {reading && fields.map(field => {
        const [min, max] = bounds(field);
        const n = anchors[field], value = screenSize(sizeAtAnchor(field));
        const label = fmt(t('canvasType.pointLabel'), { zoom: n, role: t(seriesLabels[roleFor(field)]) });
        return <g key={field} transform={`translate(${plotX(n)} ${plotY(sizeAtAnchor(field))})`}
          className="curve-handle" data-cursor="resize-height" data-series={roleFor(field)} data-canvas-type-handle={field}
          tabIndex={0} role="slider" aria-label={label} aria-orientation="vertical" aria-describedby={hint}
          aria-valuemin={screenSize(min)} aria-valuemax={screenSize(max)} aria-valuenow={value} aria-valuetext={`${value} px`}
          onFocus={() => { setFocused(field); setHovered(null); }} onBlur={() => setFocused(null)}
          onPointerEnter={() => setHovered(field)} onPointerLeave={() => setHovered(null)}
          onPointerDown={event => start(event, field)} onKeyDown={event => key(event, field)}>
          <rect x="-16" y="-16" width="32" height="32" fill="transparent" />
          <circle className="curve-focus-ring" r="8.5" />
          <circle className="curve-anchor" r="4.5" />
        </g>;
      })}
      {highlighted && valueLabel && <g className="curve-value" aria-hidden="true" data-canvas-type-point-value={highlighted}
        transform={`translate(${plotX(anchors[highlighted]) + (highlighted === 'summaryExponent' ? -39 : 39)} ${plotY(sizeAtAnchor(highlighted))})`}>
        <rect x="-29" y="-10" width="58" height="20" rx="4" />
        <text textAnchor="middle" dominantBaseline="central">{valueLabel}</text>
      </g>}
    </svg>
    <dl className="canvas-type-curve-legend" data-plateau={threshold?.side}>
      {threshold ? <div>
        <dt>{fmt(t(`canvasType.plateau.${threshold.side}`), { zoom: threshold.percent })}</dt>
        <dd><b>{screenSize(threshold.size)} px</b></dd>
      </div> : lines.map(({ item }) => <div key={item.id} data-series={item.id} data-current-rule={item.id === rule.id || undefined}>
        <dt><i aria-hidden="true" />{reading ? t(seriesLabels[item.id as keyof typeof seriesLabels])
          : t(item.sample === 'rowGap' || item.sample === 'columnGap' ? 'canvasType.visibleGap' : 'canvasType.currentValue')}</dt>
        <dd><b>{screenSize(item.evaluate(context))} px</b></dd>
      </div>)}
    </dl>
  </figure>;
}
