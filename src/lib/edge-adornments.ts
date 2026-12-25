import type { ThoughtEdge } from '../types';
import { isDirectedContextEdge } from './graph';

type ArrowSlot = { index: number; count: number };
const slotsByGraph = new WeakMap<ThoughtEdge[], Map<string, ArrowSlot>>();

/** Only one-way arrivals need space for an arrow at the shared port. */
export function edgeArrowSlots(edges: ThoughtEdge[]) {
  const cached = slotsByGraph.get(edges);
  if (cached) return cached;
  const slots = new Map<string, ArrowSlot>();
  const ports = new Map<string, ArrowSlot[]>();
  for (const edge of edges) {
    if (edge.hidden || !isDirectedContextEdge(edge)) continue;
    const key = JSON.stringify([edge.target, edge.targetHandle?.replace(/^(in|out)-/, '')]);
    const port = ports.get(key) ?? [];
    const slot = { index: port.length, count: 0 };
    port.push(slot);
    ports.set(key, port);
    slots.set(edge.id, slot);
  }
  for (const port of ports.values()) for (const slot of port) slot.count = port.length;
  slotsByGraph.set(edges, slots);
  return slots;
}

export function arrowTransform(arrow: { x: number; y: number; angle: number; scale: number }) {
  return `translate(${arrow.x} ${arrow.y}) rotate(${arrow.angle}) scale(${arrow.scale})`;
}

/** Sample the rendered route so direction and order stay attached to their edge.
 * The detached SVG is only a geometry calculator; it never enters the canvas. */
export function edgeAdornments(path: string, slot?: ArrowSlot, inspectSource = false) {
  const meter = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  meter.setAttribute('d', path);
  const length = meter.getTotalLength();
  if (!Number.isFinite(length) || length < 1) return null;
  const at = (distance: number) => meter.getPointAtLength(Math.max(0, Math.min(length, distance)));
  const tangent = (distance: number) => {
    const before = at(distance - 1), after = at(distance + 1);
    return Math.atan2(after.y - before.y, after.x - before.x);
  };
  // Keep the arrow clear of the square handle. Stagger shared arrivals without
  // moving ports or changing the route, with a proportional limit for short gaps.
  const inset = slot ? Math.min(slot.count > 1 ? 30 + slot.index * 18 : 18, length * 0.28) : 0;
  const arrowDistance = length - inset;
  const tip = slot && at(arrowDistance);
  // Two-way edges still have an independent input order at either end.
  const badgeInset = Math.min(length * 0.62, Math.max(90, inset + 40));
  const badgeDistance = inspectSource ? badgeInset : length - badgeInset;
  const badge = at(badgeDistance);
  const badgeAngle = tangent(badgeDistance);
  return {
    arrow: tip && { x: tip.x, y: tip.y, angle: tangent(arrowDistance) * 180 / Math.PI, scale: Math.min(1, length / 40) },
    badge: { x: badge.x, y: badge.y, normalX: -Math.sin(badgeAngle), normalY: Math.cos(badgeAngle) },
  };
}
