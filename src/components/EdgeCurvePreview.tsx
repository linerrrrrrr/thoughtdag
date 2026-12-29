import { useId, useMemo, useState, type PointerEvent } from 'react';
import { fmt, useT } from '../i18n';
import { createEdgeAnchorResolver } from '../lib/edge-anchors';
import type { EdgeRoutingSettings } from '../lib/edge-path-geometry';
import { routingExample, routingPreview } from '../lib/edge-routing-examples';

type Drag = { id: string; pointerId: number; dx: number; dy: number };
const { width, height } = routingPreview;
const clamp = (value: number, max: number) => Math.max(4, Math.min(Math.round(value), max - 4));

function pointerPosition(event: PointerEvent<SVGRectElement>) {
  const matrix = event.currentTarget.getScreenCTM();
  return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
}

export default function EdgeCurvePreview({ settings }: { settings: EdgeRoutingSettings }) {
  const t = useT();
  const descriptionId = useId();
  const routeMode = settings.defaultRoute;
  const [boxes, setBoxes] = useState(routingPreview.boxes);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [resolver] = useState(createEdgeAnchorResolver);
  const { path, start, end, sourceSide, targetSide } = useMemo(
    () => routingExample(boxes, settings, resolver, drag?.id), [boxes, settings, resolver, drag?.id]);
  const move = (id: string, x: number, y: number) => {
    setBoxes(current => current.map(box => box.id === id
      ? { ...box, x: clamp(x, width - box.width), y: clamp(y, height - box.height) } : box));
  };
  const movePointer = (event: PointerEvent<SVGRectElement>) => {
    if (drag?.pointerId !== event.pointerId) return;
    const point = pointerPosition(event);
    if (point) move(drag.id, point.x - drag.dx, point.y - drag.dy);
  };
  const endDrag = (event: PointerEvent<SVGRectElement>) => {
    if (drag?.pointerId === event.pointerId) setDrag(null);
  };
  // Read the actual lead tips after the router has reserved space for the turn.
  const segments = (path.match(/[MLCQ][^MLCQ]*/g) ?? []).map(segment => ({
    command: segment[0], coordinates: (segment.slice(1).match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number),
  }));
  const cubics = segments.filter(segment => segment.command === 'C');
  const hasLeads = settings.leadLength > 0 && segments[1]?.command === 'L' && segments.at(-1)?.command === 'L';
  const [sx, sy] = hasLeads ? segments[1].coordinates : [start.x, start.y];
  const [tx, ty] = hasLeads ? segments.at(-2)!.coordinates.slice(-2) : [end.x, end.y];
  const length = Math.min(Math.hypot(sx - start.x, sy - start.y), Math.hypot(tx - end.x, ty - end.y));
  const aligned = (start.x === end.x && (start.y < end.y
    ? sourceSide === 'bottom' && targetSide === 'top' : sourceSide === 'top' && targetSide === 'bottom'))
    || (start.y === end.y && (start.x < end.x
      ? sourceSide === 'right' && targetSide === 'left' : sourceSide === 'left' && targetSide === 'right'));
  // Express controls on the full parameter span when a cubic is split in half.
  const spans = cubics.length;
  const guides = spans && !aligned ? [
    [sx, sy, cubics[0].coordinates[0], cubics[0].coordinates[1]],
    [tx, ty, cubics[spans - 1].coordinates[2], cubics[spans - 1].coordinates[3]],
  ] : [];
  const shortened = hasLeads && length + 0.001 < settings.leadLength;
  const guide = aligned ? t('edgeRouting.alignedGuide') : routeMode === 'orthogonal'
    ? t('edgeRouting.elbowGuide') : t('edgeRouting.curveGuide');

  return <figure className="canvas-routing-preview" data-routing-preview={routeMode}>
    <svg viewBox={`0 0 ${width} ${height}`} role="group" data-routing-curve-preview={routeMode === 'curve' ? '' : undefined}
      data-routing-orthogonal-preview={routeMode === 'orthogonal' ? '' : undefined}
      data-preview-out={sourceSide} data-preview-in={targetSide}
      aria-label={t(routeMode === 'curve' ? 'edgeRouting.curvePreview' : 'edgeRouting.orthogonalPreview')}
      aria-describedby={descriptionId}>
      <desc id={descriptionId} data-routing-shortened={shortened || undefined}>
        {t('edgeRouting.moveHint')} {shortened ? fmt(t('edgeRouting.shortened'), { length: Number(length.toFixed(1)) }) : guide}
      </desc>
      {boxes.map(({ id, ...box }) => <rect key={id} className="routing-preview-node" {...box} rx="4"
        data-preview-node={id} data-cursor={drag?.id === id ? 'dragging' : 'draggable'}
        role="group" tabIndex={0} aria-label={t(id === 'source' ? 'edgeRouting.sourceNode' : 'edgeRouting.targetNode')}
        aria-describedby={descriptionId} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={event => {
          if (drag || event.button !== 0 || !event.isPrimary) return;
          const point = pointerPosition(event);
          if (!point) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ id, pointerId: event.pointerId, dx: point.x - box.x, dy: point.y - box.y });
        }}
        onPointerMove={movePointer} onPointerUp={event => { movePointer(event); endDrag(event); }}
        onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onKeyDown={event => {
          if (drag || event.nativeEvent.isComposing) return;
          const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
          const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (!dx && !dy) return;
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 10 : 1;
          move(id, box.x + dx * step, box.y + dy * step);
        }} />)}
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
  </figure>;
}
