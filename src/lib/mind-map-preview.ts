import { getBezierPath, Position, type XYPosition as Point, type Rect } from '@xyflow/react';
import type { ThoughtNode } from '../types';
import { resolveEdgeAnchors, type AnchorSide } from './edge-anchors';
import { useEdgeRoutingPreferences } from './edge-routing-preferences';

const directions = {
  left: [-1, 0, Position.Left, Position.Right],
  right: [1, 0, Position.Right, Position.Left],
  top: [0, -1, Position.Top, Position.Bottom],
  bottom: [0, 1, Position.Bottom, Position.Top],
} as const;

export const topicSides = Object.keys(directions) as AnchorSide[];
export function topicPort(box: Rect, side: AnchorSide) {
  const [nx, ny] = directions[side];
  return { x: box.x + (1 + nx) * box.width / 2, y: box.y + (1 + ny) * box.height / 2 };
}

export function closestTopicPort(box: Rect, point: Point) {
  return topicSides.find(side => {
    const p = topicPort(box, side);
    return Math.hypot(point.x - p.x, point.y - p.y) <= 16;
  });
}

/** Resolve once in graph coordinates. A pointer sweeping across an existing
 * target must not change the source side, or snap the free end. A chosen
 * point only anchors this preview. The committed edge uses automatic routing. */
export function previewPort(source: ThoughtNode, box: Rect, start: Point, at: Point, zoom: number): AnchorSide {
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const near = Math.abs(start.x - cx) < box.width / 2 + 155 && Math.abs(start.y - cy) < box.height / 2 + 92;
  let dx = at.x - (near ? start.x : cx);
  const dy = at.y - (near ? start.y : cy);
  if (Math.hypot(dx, dy) < 1) dx = source.data.mindMap?.side === 'left' ? -1 : 1;
  const distance = Math.max(1 / zoom, 240 / Math.hypot(dx, dy));
  const target = { ...source, id: 'preview-' + source.id, width: 110, height: 40, measured: { width: 110, height: 40 },
    position: { x: source.position.x + box.width / (2 * zoom) + dx * distance - 55,
      y: source.position.y + box.height / (2 * zoom) + dy * distance - 20 } };
  const edge = { id: 'pending', source: source.id, target: target.id, data: { mindMap: true } };
  return resolveEdgeAnchors(edge, [source, target], undefined, undefined, undefined,
    useEdgeRoutingPreferences.getState().settings)?.sourceSide ?? (dx < 0 ? 'left' : 'right');
}

export function topicPreviewPath(side: AnchorSide, box: Rect, to: Point, zoom: number, turn: { sign: number }) {
  const from = topicPort(box, side);
  const [nx, ny, outgoing, incoming] = directions[side];
  const u = (to.x - from.x) * nx + (to.y - from.y) * ny;
  const v = (to.y - from.y) * nx - (to.x - from.x) * ny;
  const lead = useEdgeRoutingPreferences.getState().settings.leadLength * zoom;
  const length = Math.hypot(u, v);
  if (u >= 0) {
    turn.sign = 0;
    const straight = Math.min(lead, length * .18, u * .27);
    const [tail] = getBezierPath({ sourceX: from.x + nx * straight, sourceY: from.y + ny * straight,
      sourcePosition: outgoing, targetX: to.x, targetY: to.y, targetPosition: incoming, curvature: .14 });
    return { from, path: 'M ' + from.x + ',' + from.y + ' ' + tail.replace(/^M/, 'L') };
  }

  // Carry the same bend around the contour when the pointer doubles back.
  // Keep the tangent continuous, even at the frame that crosses the source.
  const depth = nx ? box.width : box.height;
  const half = (nx ? box.height : box.width) / 2;
  const point = (x: number, y: number) => (from.x + nx * x - ny * y) + ',' + (from.y + ny * x + nx * y);
  if (!turn.sign) turn.sign = v < 0 ? -1 : 1;
  const clearance = half + Math.max(7, Math.min(18, 14 * zoom));
  // Keep the elbow on its original side even as the pointer circles the
  // far edge. Ease it back toward the port as the pointer comes forward.
  // Interpolating the entire pointer-to-elbow span here amplifies small moves.
  const reach = -u * Math.max(.45, Math.min(.8, clearance / depth));
  const across = turn.sign * Math.min(clearance, Math.max(reach, turn.sign * v));
  const corner = Math.max(-depth, u) + Math.min(depth * .34, -u * .34, Math.abs(across) * .6, 7);
  const entry = Math.min(lead, length * .16, -u * .24);
  const arm = Math.min(Math.abs(across) * .72, 24 * zoom, length * .34, -u * .83);
  const path = 'M ' + point(0, 0) + ' L ' + point(entry, 0)
    + ' C ' + point(entry + arm, 0) + ' ' + point(entry + arm, across) + ' ' + point(0, across)
    + ' L ' + point(corner, across) + ' C ' + point(corner - .72 * (corner - u), across)
    + ' ' + point(u, across + .28 * (v - across)) + ' ' + to.x + ',' + to.y;
  return { from, path };
}
