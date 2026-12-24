import { useId, useMemo } from 'react';
import { fmt, useT } from '../i18n';
import type { EdgeRouteMode, EdgeRoutingSettings } from '../lib/edge-path-geometry';
import { routingExample, type RoutingScene } from '../lib/edge-routing-examples';

export default function EdgeCurvePreview({ settings, routeMode = settings.defaultRoute, scene = 'offset' }: {
  settings: EdgeRoutingSettings; routeMode?: Exclude<EdgeRouteMode, 'auto'>; scene?: RoutingScene;
}) {
  const t = useT();
  const descriptionId = useId();
  const { boxes, path, start, end, sourceSide, targetSide } = useMemo(
    () => routingExample(scene, { ...settings, defaultRoute: routeMode }), [settings, routeMode, scene]);
  // Read the actual lead tips after the router has reserved space for the turn.
  const segments = (path.match(/[MLCQ][^MLCQ]*/g) ?? []).map(segment => ({
    command: segment[0], coordinates: (segment.slice(1).match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number),
  }));
  const cubics = segments.filter(segment => segment.command === 'C');
  const hasLeads = settings.leadLength > 0 && segments[1]?.command === 'L' && segments.at(-1)?.command === 'L';
  const [sx, sy] = hasLeads ? segments[1].coordinates : [start.x, start.y];
  const [tx, ty] = hasLeads ? segments.at(-2)!.coordinates.slice(-2) : [end.x, end.y];
  const length = Math.hypot(sx - start.x, sy - start.y);
  // Express controls on the full parameter span when a cubic is split in half.
  const spans = cubics.length;
  const guides = spans && scene !== 'stacked' ? [
    [sx, sy, cubics[0].coordinates[0], cubics[0].coordinates[1]],
    [tx, ty, cubics[spans - 1].coordinates[2], cubics[spans - 1].coordinates[3]],
  ] : [];
  const caption = scene === 'stacked' ? t('edgeRouting.stackedGuide') : routeMode === 'orthogonal'
    ? t('edgeRouting.elbowGuide') : scene === 'shallow' ? t('edgeRouting.shallowGuide') : t('edgeRouting.curveGuide');

  return <figure className="canvas-routing-preview" data-routing-preview={routeMode} data-preview-scene={scene}>
    <svg viewBox="0 0 280 128" role="img" data-routing-curve-preview={routeMode === 'curve' ? '' : undefined}
      data-routing-orthogonal-preview={routeMode === 'orthogonal' ? '' : undefined}
      data-preview-out={sourceSide} data-preview-in={targetSide}
      aria-label={t(routeMode === 'curve' ? 'edgeRouting.curvePreview' : 'edgeRouting.orthogonalPreview')}
      aria-describedby={descriptionId}>
      {boxes.map(box => <rect key={box.y} className="routing-preview-node" {...box} rx="4" />)}
      {guides.map(([x, y, cx, cy], i) => <g key={i} className="routing-preview-guide">
        <line x1={x} y1={y} x2={x + (cx - x) * spans} y2={y + (cy - y) * spans} />
      </g>)}
      <path className="routing-preview-path" data-preview-route d={path} fill="none" />
      <g className="routing-preview-port">
        {hasLeads && <><circle data-preview-lead cx={sx} cy={sy} r="2" /><circle data-preview-lead cx={tx} cy={ty} r="2" /></>}
      </g>
      <g className="routing-preview-control">
        {guides.map(([x, y, cx, cy], i) => <circle key={i} data-preview-control cx={x + (cx - x) * spans}
          cy={y + (cy - y) * spans} r="3" />)}
      </g>
      <g className="routing-preview-port">
        <circle cx={start.x} cy={start.y} r="2.4" />
        <circle cx={end.x} cy={end.y} r="2.4" />
      </g>
    </svg>
    <figcaption id={descriptionId} className="text-control text-ink-muted">
      {caption}
      {hasLeads && length + 0.001 < settings.leadLength && <span className="block" data-routing-shortened>
        {fmt(t('edgeRouting.shortened'), { length: Number(length.toFixed(1)) })}
      </span>}
    </figcaption>
  </figure>;
}
