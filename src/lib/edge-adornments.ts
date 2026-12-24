import type { ThoughtEdge } from '../types';
import { edgeRelation } from './graph';

type ArrowSlot = { index: number; count: number };
type ArrowSlots = { target: ArrowSlot; source?: ArrowSlot };
const slotsByGraph = new WeakMap<ThoughtEdge[], Map<string, ArrowSlots>>();

/** Both handles on a side share one physical port. Allocate its arriving
 * arrows together, regardless of which end is persisted as the source. */
export function edgeArrowSlots(edges: ThoughtEdge[]) {
  const cached = slotsByGraph.get(edges);
  if (cached) return cached;
  const slots = new Map<string, ArrowSlots>();
  const ports = new Map<string, ArrowSlot[]>();
  function arrive(node: string, handle?: string | null) {
    const key = JSON.stringify([node, handle?.replace(/^(in|out)-/, '')]);
    const port = ports.get(key) ?? [];
    const slot = { index: port.length, count: 0 };
    port.push(slot);
    ports.set(key, port);
    return slot;
  }
  for (const edge of edges) {
    const relation = edgeRelation(edge);
    if (edge.hidden || relation === 'association') continue;
    slots.set(edge.id, {
      target: arrive(edge.target, edge.targetHandle),
      source: relation === 'bidirectional' ? arrive(edge.source, edge.sourceHandle) : undefined,
    });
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
export function edgeAdornments(path: string, incomingIndex: number, incomingCount: number,
  source?: ArrowSlot, mindMap = false, inspectSource = false) {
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
  const stagger = (index: number, count: number) => count > 1 ? 30 + index * 18 : 18;
  const inset = Math.min(stagger(incomingIndex, incomingCount), length * 0.28);
  // Leave space for the branch collapse control and shrink both arrowheads
  // together when the gap cannot accommodate their two 11-unit bases.
  const reverseInset = source ? Math.min(
    mindMap ? 46 + source.index * 18 : stagger(source.index, source.count),
    length * (mindMap ? 0.42 : 0.28)) : 0;
  const arrowDistance = length - inset;
  const scale = Math.min(1, source ? (arrowDistance - reverseInset) / 28 : length / 40);
  const arrowAt = (distance: number, reverse: boolean) => {
    const { x, y } = at(distance);
    return { x, y, angle: tangent(distance) * 180 / Math.PI + (reverse ? 180 : 0), scale };
  };
  const badgeInset = Math.min(length * 0.62, Math.max(90, (inspectSource ? reverseInset : inset) + 40));
  const badgeDistance = inspectSource ? badgeInset : length - badgeInset;
  const badge = at(badgeDistance);
  const badgeAngle = tangent(badgeDistance);
  return {
    arrow: arrowAt(arrowDistance, false),
    reverse: source && arrowAt(reverseInset, true),
    badge: { x: badge.x, y: badge.y, normalX: -Math.sin(badgeAngle), normalY: Math.cos(badgeAngle) },
  };
}
