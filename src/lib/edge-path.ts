import type { Position } from '@xyflow/system';
import { shallow } from 'zustand/vanilla/shallow';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { nodeHeight } from './layout';
import { NODE_CSS_WIDTH } from './constants';
import { handleSide, resolveEdgeAnchors, rulerSourceHandle, sideAnchorOffset, type AnchorSide } from './edge-anchors';

import { normalizeEdgeRoutingSettings, resolveEdgeRoute, routeMeasuredEdge, type Card, type EdgeLane, type EdgeRouteMode, type EdgeRoutingSettings, type Pt, type RoutedPath } from './edge-path-geometry';

export { DEFAULT_EDGE_ROUTING_SETTINGS, nativeBezier, normalizeEdgeRoutingSettings, resolveEdgeRoute, type EdgeRouteMode, type EdgeRoutingSettings, type RoutedPath } from './edge-path-geometry';

export interface EdgeRoutingContext {
  readonly cards: readonly Card[];
  readonly lanes: ReadonlyMap<string, EdgeLane>;
  readonly settings: Readonly<EdgeRoutingSettings>;
}
export interface EdgeRouteOptions {
  edgeId?: string;
  context?: EdgeRoutingContext;
  /** Convenience for one-off routes. Memoize createEdgeRoutingContext for a graph. */
  edges?: readonly ThoughtEdge[];
  settings?: Partial<EdgeRoutingSettings>;
}

function visibleCards(nodes: readonly ThoughtNode[]): Card[] {
  return nodes.filter((node) => !node.hidden && node.data.stepKind !== 'frame').map((node) => ({
    id: node.id, x1: node.position.x, y1: node.position.y, centered: !!node.data.mindMap,
    x2: node.position.x + (node.measured?.width ?? node.width ?? NODE_CSS_WIDTH),
    y2: node.position.y + (node.measured?.height ?? node.height ?? nodeHeight(node)),
  }));
}

/** Per-canvas immutable plan; geometric order avoids crossed fan-outs. */
export function createEdgeRoutingContext(nodes: readonly ThoughtNode[], edges: readonly ThoughtEdge[], settings?: Partial<EdgeRoutingSettings>): EdgeRoutingContext {
  const normalizedSettings = normalizeEdgeRoutingSettings(settings);
  const cards = visibleCards(nodes), visible = new Set(cards.map((card) => card.id));
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const groups = new Map<string, { id: string; across: number; along: number }[]>(), lanes = new Map<string, EdgeLane>();
  const anchor = (id: string, side: AnchorSide): Pt => {
    const card = cardById.get(id)!;
    const height = card.y2 - card.y1;
    return side === 'left' || side === 'right'
      ? { x: side === 'left' ? card.x1 : card.x2, y: card.y1 + sideAnchorOffset(height, card.centered) }
      : { x: (card.x1 + card.x2) / 2, y: side === 'top' ? card.y1 : card.y2 };
  };
  for (const edge of edges) {
    if (edge.hidden || !visible.has(edge.source) || !visible.has(edge.target)) continue;
    const markId = rulerSourceHandle(edge.sourceHandle);
    const fallback = (markId || !handleSide(edge.sourceHandle) || !handleSide(edge.targetHandle))
      ? resolveEdgeAnchors(edge, nodeById, undefined, undefined, undefined, normalizedSettings) : null;
    const sourceSide = (markId ? fallback?.sourceSide : handleSide(edge.sourceHandle)) ?? fallback?.sourceSide ?? 'bottom';
    const targetSide = handleSide(edge.targetHandle) ?? fallback?.targetSide ?? 'top';
    const source = markId && fallback ? fallback.sourceAnchor : anchor(edge.source, sourceSide), target = anchor(edge.target, targetSide);
    const rulerSource = !!markId && !!rulerSourceHandle(fallback?.sourceHandle);
    lanes.set(edge.id, { sourceOffset: 0, targetOffset: 0, sourceStep: 0, targetStep: 0, obstacleOffset: 0, ...(rulerSource && { rulerSource }) });
    for (const [key, side, opposite] of [
      [`source:${edge.source}:${markId ?? sourceSide}`, sourceSide, target],
      [`target:${edge.target}:${targetSide}`, targetSide, source],
    ] as const) {
      const group = groups.get(key) ?? [];
      const horizontal = side === 'left' || side === 'right';
      group.push({ id: edge.id, across: horizontal ? opposite.y : opposite.x, along: horizontal ? opposite.x : opposite.y });
      groups.set(key, group);
    }
  }
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.across - b.across || a.along - b.along || a.id.localeCompare(b.id));
    for (let index = 0; index < group.length; index++) {
      const lane = lanes.get(group[index].id)!;
      lane[key.startsWith('source:') ? 'sourceOffset' : 'targetOffset'] = (index - (group.length - 1) / 2) * 20;
      lane[key.startsWith('source:') ? 'sourceStep' : 'targetStep'] = index * 14;
      // Distinct obstacle contours keep siblings apart after their port fan-out.
      lane.obstacleOffset = Math.max(lane.obstacleOffset, index * 14);
    }
  }
  return { cards, lanes, settings: normalizedSettings };
}

/** Selection and editing change node and edge objects without necessarily
 * changing any route. Keep just the last geometry plan for this canvas. */
export function createEdgeRoutingPlanner() {
  let previous: EdgeRoutingContext | undefined;
  return (...args: Parameters<typeof createEdgeRoutingContext>): EdgeRoutingContext => {
    const plan = createEdgeRoutingContext(...args);
    const prior = previous;
    if (prior && shallow(plan.settings, prior.settings) && plan.cards.length === prior.cards.length
      && plan.lanes.size === prior.lanes.size && plan.cards.every((card, i) => shallow(card, prior.cards[i]))) {
      let sameLanes = true;
      for (const [id, lane] of plan.lanes) {
        if (!shallow(lane, prior.lanes.get(id))) { sameLanes = false; break; }
      }
      if (sameLanes) return prior;
    }
    previous = plan;
    return plan;
  };
}

/** Route one rendered edge; a shared context separates port and obstacle lanes. */
export function routeEdge(
  sourceX: number, sourceY: number, sourcePosition: Position | undefined,
  targetX: number, targetY: number, targetPosition: Position | undefined,
  sourceId: string, targetId: string, nodes: ThoughtNode[],
  routeMode: EdgeRouteMode = 'auto', options: EdgeRouteOptions = {},
): RoutedPath {
  const context = options.context ?? (options.edges ? createEdgeRoutingContext(nodes, options.edges, options.settings) : undefined);
  const settings = context?.settings ?? normalizeEdgeRoutingSettings(options.settings);
  if (routeMode === 'auto') {
    const sourceRoute = nodes.find(node => node.id === sourceId)?.data.edgeRouteDefault;
    routeMode = resolveEdgeRoute(routeMode, sourceRoute, settings.defaultRoute);
  }
  return routeMeasuredEdge(
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, sourceId, targetId,
    routeMode, context?.cards ?? visibleCards(nodes), settings,
    options.edgeId ? context?.lanes.get(options.edgeId) : undefined,
  );
}
