import type { Position } from '@xyflow/system';
import {
  DEFAULT_EDGE_ROUTING_SETTINGS, measureRoute, normalizeEdgeRoutingSettings, routeMeasuredEdge,
  type Card, type EdgeRoutingSettings, type Pt,
} from './edge-path-geometry';

interface PortCandidate {
  sourceSide: 'top' | 'right' | 'bottom' | 'left';
  targetSide: 'top' | 'right' | 'bottom' | 'left';
  sourceAnchor: Pt;
  targetAnchor: Pt;
  axis: 'horizontal' | 'vertical';
}

/** Port choice uses the same obstacle and endpoint constraints as rendering.
 * The connector's cosmetic controls stay at their baseline while comparing
 * candidates, so adjusting curvature cannot make a stationary wire jump sides.
 * A small switching cost supplies hysteresis; axis preference only breaks ties.
 */
export function selectPortPair<T extends PortCandidate>(
  candidates: readonly T[], cards: readonly Card[], sourceId: string, targetId: string,
  preferredAxis: PortCandidate['axis'], previous?: PortCandidate,
  preferences?: Partial<EdgeRoutingSettings>, rulerSource = false,
): T {
  const settings = normalizeEdgeRoutingSettings({ ...preferences,
    curvature: DEFAULT_EDGE_ROUTING_SETTINGS.curvature,
    endpointPerpendicularity: 1, cornerRadius: 0 });
  const obstacles = settings.avoidObstacles ? cards : cards.filter(card => card.id === sourceId || card.id === targetId);
  const penalty = (candidate: T) => (candidate.axis === preferredAxis ? 0 : 1)
    + (previous && (candidate.sourceSide !== previous.sourceSide || candidate.targetSide !== previous.targetSide) ? 8 : 0);
  const ranked = candidates.map(candidate => ({ candidate, penalty: penalty(candidate),
    bound: Math.hypot(candidate.targetAnchor.x - candidate.sourceAnchor.x, candidate.targetAnchor.y - candidate.sourceAnchor.y) }))
    .sort((a, b) => a.bound + a.penalty - b.bound - b.penalty);
  let best = ranked[0].candidate, bestCost = Infinity;
  for (const { candidate, bound, penalty: bias } of ranked) {
    // A routed path cannot beat the Euclidean distance between its endpoints.
    // Most ordinary connections need only one or two actual routing searches.
    if (bound + bias >= bestCost) continue;
    const { sourceAnchor: source, targetAnchor: target, sourceSide, targetSide } = candidate;
    const route = routeMeasuredEdge(source.x, source.y, sourceSide as Position, target.x, target.y, targetSide as Position,
      sourceId, targetId, settings.defaultRoute, cards, settings,
      rulerSource ? { sourceOffset: 0, targetOffset: 0, sourceStep: 0, targetStep: 0, obstacleOffset: 0, rulerSource: true } : undefined);
    const measured = measureRoute(route.path, obstacles);
    if (measured.blocked || !Number.isFinite(measured.length)) continue;
    const cost = measured.length + measured.bendCost + bias;
    if (cost < bestCost) { best = candidate; bestCost = cost; }
  }
  // Overlapping cards can cover every port. Keep a deterministic visible pair
  // until the user separates them; do not mistake an unsafe fallback for a win.
  return best;
}
