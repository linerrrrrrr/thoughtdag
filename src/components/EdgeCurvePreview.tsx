import { Position } from '@xyflow/react';
import { useId } from 'react';
import { fmt, useT } from '../i18n';
import { routeMeasuredEdge, type EdgeRouteMode, type EdgeRoutingSettings } from '../lib/edge-path-geometry';

const start = { x: 48, y: 18 };
const end = { x: 232, y: 110 };
const cards = [{ id: 'source', x1: 2, y1: 6, x2: 48, y2: 30 }, { id: 'target', x1: 232, y1: 98, x2: 278, y2: 122 }];

export default function EdgeCurvePreview({ settings, routeMode = 'curve' }: {
  settings: EdgeRoutingSettings; routeMode?: Exclude<EdgeRouteMode, 'auto'>;
}) {
  const t = useT();
  const descriptionId = useId();
  const route = routeMeasuredEdge(start.x, start.y, Position.Right, end.x, end.y, Position.Left,
    'source', 'target', routeMode, cards, settings);
  // Show both the straight portions and the control arms of the actual cubic.
  const segments = (route.path.match(/[MLCQ][^MLCQ]*/g) ?? []).map(segment => ({
    command: segment[0], coordinates: (segment.slice(1).match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number),
  }));
  const cubics = segments.filter(segment => segment.command === 'C');
  const firstCoordinates = cubics[0]?.coordinates ?? segments[1]?.coordinates ?? [start.x, start.y];
  const lastCubic = cubics.at(-1);
  const tail = segments.at(-1);
  const lastCoordinates = lastCubic?.coordinates.slice(2, 4)
    ?? (tail?.command === 'L' ? segments.at(-2)?.coordinates.slice(-2) : tail?.coordinates.slice(0, 2));
  const leads = lastCubic && segments[1]?.command === 'L' && tail?.command === 'L'
    ? [segments[1].coordinates, lastCubic.coordinates.slice(-2)] : [];
  const first = { x: firstCoordinates[0], y: firstCoordinates[1] };
  const last = { x: lastCoordinates?.[0] ?? end.x, y: lastCoordinates?.[1] ?? end.y };
  const angle = Math.atan2(first.y - start.y, first.x - start.x) * 180 / Math.PI;
  const angleLabel = fmt(t('edgeRouting.previewAngle'), { angle: Number(angle.toFixed(1)) });

  return <figure className="canvas-routing-preview" data-routing-preview={routeMode}>
    <svg viewBox="0 0 280 128" role="img" data-routing-curve-preview={routeMode === 'curve' ? '' : undefined}
      data-routing-orthogonal-preview={routeMode === 'orthogonal' ? '' : undefined}
      aria-label={t(routeMode === 'curve' ? 'edgeRouting.curvePreview' : 'edgeRouting.orthogonalPreview')}
      aria-describedby={descriptionId}>
      <desc id={descriptionId} data-preview-angle>{angleLabel}</desc>
      <rect className="routing-preview-node" x="2" y="6" width="46" height="24" rx="4" />
      <rect className="routing-preview-node" x="232" y="98" width="46" height="24" rx="4" />
      <g className="routing-preview-guide">
        <line x1={start.x} y1={start.y} x2={first.x} y2={first.y} />
        <line x1={end.x} y1={end.y} x2={last.x} y2={last.y} />
      </g>
      <path className="routing-preview-path" data-preview-route d={route.path} fill="none" />
      <g className="routing-preview-port">
        {leads.map(([x, y], index) => <circle key={index} data-preview-lead cx={x} cy={y} r="2" />)}
      </g>
      <g className="routing-preview-control">
        <circle data-preview-control cx={first.x} cy={first.y} r="3" />
        <circle data-preview-control cx={last.x} cy={last.y} r="3" />
      </g>
      <g className="routing-preview-port">
        <circle cx={start.x} cy={start.y} r="2.4" />
        <circle cx={end.x} cy={end.y} r="2.4" />
      </g>
    </svg>
  </figure>;
}
