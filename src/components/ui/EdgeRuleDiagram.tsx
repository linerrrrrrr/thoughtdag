import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Position } from '@xyflow/react';
import { useI18n, useT } from '../../i18n';
import { designRuleById, designRuleValue, type EdgeRuleId, type RuleContext } from '../../lib/design-rule-catalog';
import { cubicPoint, DEFAULT_EDGE_ROUTING_SETTINGS, nativeBezier } from '../../lib/edge-path-geometry';
import { edgeAdornments } from '../../lib/edge-adornments';
import './EdgeRuleDiagram.css';

const callouts = [
  { id: 'edgeStroke', x: .27, top: true }, { id: 'edgeLabel', x: .73, top: true },
  { id: 'edgeHit', x: .27, top: false }, { id: 'edgeOrder', x: .73, top: false },
] as const;

export default function EdgeRuleDiagram({ selected, context, pan, onSelect }: {
  selected: EdgeRuleId; context: RuleContext; pan: { x: number; y: number }; onSelect?: (id: string) => void;
}) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = host.current!;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const diagram = useMemo(() => {
    if (!width || !height) return null;
    const inset = width * .055, card = Math.min(70, width * .17);
    const start = { x: inset + card, y: height * .39 };
    const second = { x: start.x, y: height * .64 };
    const end = { x: width - inset - card, y: height * .50 };
    const route = (point: typeof start) => nativeBezier(point, end, Position.Right, Position.Left, DEFAULT_EDGE_ROUTING_SETTINGS);
    const upper = route(start), lower = route(second);
    const arrow = edgeAdornments(upper.route.path, 0, 2)?.arrow;
    const badge = edgeAdornments(lower.route.path, 1, 2)?.badge;
    const order = badge ? { x: badge.x + badge.normalX * 14, y: badge.y + badge.normalY * 14 } : second;
    return { inset, card, start, second, end, upper, lower, arrow, points: {
      edgeStroke: cubicPoint(upper.curve, .14), edgeHit: cubicPoint(upper.curve, .31),
      edgeLabel: { x: upper.route.labelX, y: upper.route.labelY }, edgeOrder: order,
    } };
  }, [width, height]);
  const pixels = (key: EdgeRuleId) => designRuleValue(key, context) / context.tokens.density;
  const hit = pixels('edgeHit');
  const style = { '--diagram-label-size': pixels('edgeLabel') + 'px', '--diagram-order-size': pixels('edgeOrder') + 'px' } as CSSProperties;
  return <div ref={host} className="edge-rule-map" data-type-surface="rule-effect" data-rule-effect={selected} style={style}
    role="group" aria-label={t('canvasType.edgeParts')}>
    {diagram && <>
      <svg width="100%" height="100%" aria-hidden="true">
        <g transform={`translate(${pan.x} ${pan.y})`}>
          <path className="edge-rule-secondary" d={diagram.lower.route.path} />
          <path className="edge-rule-hit" d={diagram.upper.route.path} strokeWidth={hit}
            data-emphasized={selected === 'edgeHit' || undefined} data-rule-sample={selected === 'edgeHit' ? selected : undefined} />
          <path className="edge-rule-stroke" d={diagram.upper.route.path} strokeWidth={pixels('edgeStroke')}
            data-emphasized={selected === 'edgeStroke' || undefined} data-rule-sample={selected === 'edgeStroke' ? selected : undefined} />
          {diagram.arrow && <path className="edge-rule-arrow" d="M-4 -3.5L3 0l-7 3.5z"
            transform={`translate(${diagram.arrow.x} ${diagram.arrow.y}) rotate(${diagram.arrow.angle})`} />}
          {[diagram.start, diagram.second, diagram.end].map((port, i) => {
            const left = i === 2 ? port.x : diagram.inset;
            return <g key={i}>
              <rect className="routing-preview-node" x={left} y={port.y - 14} width={diagram.card} height="28" rx="5" />
              <text className="edge-rule-node-label" x={left + diagram.card / 2} y={port.y}>{['A', 'B', t('canvasType.edgeMerge')][i]}</text>
              <circle className="routing-preview-port" cx={port.x} cy={port.y} r="2.5" />
            </g>;
          })}
        </g>
        {onSelect && callouts.map(part => {
          const point = diagram.points[part.id];
          const x = point.x + pan.x, y = point.y + pan.y + (part.id === 'edgeHit' ? hit / 2 : 0);
          const begin = part.top ? 38 : height - 38;
          const bend = part.top ? begin + 9 : begin - 9;
          return <g key={part.id} className="map-leader" data-hot={selected === part.id || undefined}>
            <path d={`M${width * part.x} ${begin}V${bend}H${x}V${y}`} />
            {(part.id === 'edgeStroke' || part.id === 'edgeHit') && <circle cx={x} cy={y} r="2.5" />}
          </g>;
        })}
      </svg>
      {callouts.map(part => {
        const point = diagram.points[part.id];
        const position = { left: point.x + pan.x, top: point.y + pan.y + (part.id === 'edgeHit' ? hit / 2 : 0) };
        const caption = part.id === 'edgeLabel' || part.id === 'edgeOrder';
        if (!onSelect) return caption && selected === part.id ? <span key={part.id} style={position}
          className="edge-rule-caption" data-caption={part.id} data-rule-sample={part.id}>
          {part.id === 'edgeLabel' ? t('canvasType.sampleConnection') : '2'}</span> : null;
        return <label key={part.id} htmlFor={id + part.id} aria-hidden="true" data-cursor="action" style={position}
          className={caption ? 'edge-rule-caption' : 'rule-map-point'} data-caption={caption ? part.id : undefined}
          data-emphasized={selected === part.id || undefined} data-rule-sample={caption && selected === part.id ? selected : undefined}>
          {caption && (part.id === 'edgeLabel' ? t('canvasType.sampleConnection') : '2')}
        </label>;
      })}
    </>}
    {onSelect && callouts.map(part => <button type="button" key={part.id} id={id + part.id} className="edge-rule-callout"
      data-edge-rule={part.id} data-top={part.top || undefined} style={{ left: part.x * 100 + '%' }}
      aria-label={designRuleById(part.id).label[lang]} aria-pressed={selected === part.id} onClick={() => onSelect(part.id)}>
      {t(`canvasType.part.${part.id}`)}
    </button>)}
  </div>;
}
