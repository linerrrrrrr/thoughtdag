import { useCallback, useContext, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { BaseEdge, EdgeLabelRenderer, useStore as useFlowStore, type EdgeProps } from '@xyflow/react';
import { bindMoveEdge, type BoundaryTranslation } from '../lib/selection-move';
import { resolveEdgeRoute, routeEdge, type EdgeRouteMode } from '../lib/edge-path';
import { CanvasEdgeRouting, StaticEdgeLabels } from '../lib/edge-routing-context';
import { leaveRegionForObjectPick, useCanvasEditing } from '../lib/canvas-editing';
import { isViewerMode } from '../lib/viewer';
import { useT } from '../i18n';
import { canvasZoom } from '../lib/ui-scale';
import { isOverviewRulerHandle } from '../lib/overview-ruler';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { useStore } from '../store';
import { useContextInspection } from '../lib/context-inspection';
import { arrowTransform, edgeAdornments, edgeArrowSlots } from '../lib/edge-adornments';
import { branchStrokeScale, edgeDimensionStyles, edgeHitWidth, SELECTED_EDGE_WIDTH } from '../lib/canvas-dimensions';
import { edgeRelation, incomingContextEdges, isFullContextEdge } from '../lib/graph';
import './ThoughtEdgeView.css';

function LabelLayer({ children }: { children: ReactNode }) {
  const isStatic = useContext(StaticEdgeLabels);
  return isStatic ? <foreignObject className="static-edge-label" data-type-surface="canvas-geometry">{children}</foreignObject>
    : <EdgeLabelRenderer>{children}</EdgeLabelRenderer>;
}

/**
 * Custom edge registered under the 'smoothstep' type name (overrides the
 * built-in, so edges persisted before this component existed pick it up
 * with no migration). Clear connections use a whole-span Bezier between their straight leads;
 * blocked curves use a smooth obstacle route, while elbow mode stays
 * orthogonal. Both preserve port directions (see lib/edge-path). Click an edge to select
 * it to edit in the inspector. No floating toolbar covers the route.
 */
export default function ThoughtEdgeView({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
  style, selected, interactionWidth, data, sourceHandleId,
}: EdgeProps<ThoughtEdge>) {
  const requestProperties = useCanvasEditing((s) => s.requestProperties);
  const routingContext = useContext(CanvasEdgeRouting);
  // The shared plan already holds every obstacle. Subscribe only to the
  // source's routing preference when a plan is available.
  const fallbackNodes = useFlowStore(s => routingContext ? undefined : s.nodes as ThoughtNode[]);
  const sourceRoute = useFlowStore(s => s.nodeLookup.get(source)?.data.edgeRouteDefault as EdgeRouteMode | undefined);
  const edges = useFlowStore((s) => s.edges as ThoughtEdge[]);
  const fallbackEdges = routingContext ? undefined : edges;
  const zoom = useFlowStore((s) => canvasZoom(s.transform[2]));
  const t = useT();
  const inspectedTarget = useContextInspection((state) => state.targetId);
  const activeEdgeId = useContextInspection((state) => state.activeEdgeId);
  const relation = edgeRelation({ data, sourceHandle: sourceHandleId });
  const association = relation === 'association';
  const bidirectional = relation === 'bidirectional';
  const inspectSource = bidirectional && inspectedTarget === source;
  const inspecting = !association && (inspectedTarget === target || inspectSource);
  const active = inspecting && activeEdgeId === id;
  const routeMode = routingContext ? resolveEdgeRoute(data?.route, sourceRoute, routingContext.settings.defaultRoute) : data?.route;
  const label = data?.label?.trim();
  const annotationClass = 'max-w-[240px] rounded-tag border border-line bg-card px-2 py-1 text-control text-ink break-words';
  const [translation, setTranslation] = useState<BoundaryTranslation | null>(null);
  const bindEdge = useCallback((element: SVGGElement | null) =>
    element ? bindMoveEdge(element, setTranslation) : undefined, []);
  const settledRoute = useMemo(
    () => routeEdge(sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, source, target, fallbackNodes ?? [], routeMode,
      { edgeId: id, context: routingContext, edges: fallbackEdges }),
    [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, source, target, fallbackNodes, routeMode, id, routingContext, fallbackEdges],
  );

  // During group motion only a crossing wire changes shape. Use its endpoint
  // cards to keep both mounted ports and their normals; settle obstacle routing on drop.
  const crossing = translation !== null;
  const endpointCards = useMemo(() => crossing ? routingContext?.cards.filter(card => card.id === source || card.id === target) : undefined,
    [crossing, routingContext, source, target]);
  let route = settledRoute;
  if (translation) {
    const { x, y, sourceMoves } = translation;
    const movingId = sourceMoves ? source : target;
    const context = routingContext && endpointCards ? { ...routingContext, cards: endpointCards.map(card =>
      card.id === movingId ? { ...card, x1: card.x1 + x, x2: card.x2 + x, y1: card.y1 + y, y2: card.y2 + y } : card) } : undefined;
    route = routeEdge(sourceX + (sourceMoves ? x : 0), sourceY + (sourceMoves ? y : 0), sourcePosition,
      targetX + (sourceMoves ? 0 : x), targetY + (sourceMoves ? 0 : y), targetPosition,
      source, target, fallbackNodes ?? [], routeMode, { edgeId: id, context });
  }
  const { path, labelX, labelY } = route;

  // When selected, force full visibility (overrides the ancestor-dim pass)
  // and thicken the stroke as selection feedback.
  const baseStyle: CSSProperties | undefined = bidirectional
    ? { ...style, stroke: selected ? 'var(--color-accent)' : style?.stroke, strokeDasharray: 'none', strokeLinecap: 'round' }
    : association ? { ...style, stroke: selected ? 'var(--color-accent)' : 'var(--color-ink-muted)',
    strokeDasharray: '2 5', strokeLinecap: 'round' }
    : relation === 'reference' && !style?.strokeDasharray ? { ...style, strokeDasharray: '8 4' } : style;
  const emphasized = selected || active;
  const edgeStyle = emphasized ? { ...baseStyle, strokeWidth: SELECTED_EDGE_WIDTH, opacity: 1 }
    : inspecting ? { ...baseStyle, opacity: activeEdgeId ? 0.45 : 1 } : baseStyle;
  // Only the painted path follows the stroke curve. Hit testing is independent.
  const strokeScale = data?.mindMap
    ? branchStrokeScale[emphasized ? 'emphasized' : 'normal']
    : edgeDimensionStyles['--edge-stroke-scale'];
  const baseStrokeWidth = edgeStyle?.strokeWidth ?? 'var(--xy-edge-stroke-width, var(--xy-edge-stroke-width-default, 1))';
  const branchColor = data?.mindMap && !selected && !data.focusRole ? edgeStyle?.stroke : undefined;
  const visibleEdgeStyle = {
    ...edgeStyle,
    ...(isOverviewRulerHandle(sourceHandleId) && { strokeLinecap: 'butt' as const }),
    ...(branchColor && { '--topic-color': branchColor, stroke: 'var(--topic-outline, var(--topic-color))' }),
    strokeWidth: `calc((${baseStrokeWidth}) * var(--edge-stroke-scale))`,
  };

  // Order is inspection information, not a permanent part of the wire.
  const mergeIndex = useMemo(() => {
    if (!inspecting || !inspectedTarget || relation === 'reference') return -1;
    const siblings = incomingContextEdges(inspectedTarget, edges).filter(isFullContextEdge);
    if (siblings.length < 2) return -1;
    siblings.sort((a, b) => (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
    return siblings.findIndex((e) => e.id === id);
  }, [edges, inspecting, inspectedTarget, id, relation]);
  const slot = edgeArrowSlots(edges).get(id);
  const showOrder = mergeIndex >= 0;
  const adornments = useMemo(() => slot || showOrder ? edgeAdornments(path, slot, inspectSource) : null,
    [path, slot, showOrder, inspectSource]);
  const badge = adornments?.badge;
  const stroke = edgeStyle?.stroke ?? 'var(--color-accent)';

  return (
    <g ref={bindEdge} data-graph-edge={id} data-mindmap-edge={data?.mindMap || undefined} data-edge-hit-base={interactionWidth} data-edge-purpose={relation} data-context-edge-active={active || undefined}
      style={{ '--edge-stroke-scale': strokeScale,
        '--edge-default-hit': `max(var(--edge-hit-base, ${edgeHitWidth(1)}px), calc(${edgeHitWidth(.04) * .04}px / var(--tdag-zoom, 1)))`,
        '--edge-hit-base': interactionWidth === undefined ? undefined : interactionWidth + 'px' } as CSSProperties}>
      <BaseEdge
        path={path}
        style={visibleEdgeStyle}
        interactionWidth={edgeHitWidth(zoom, interactionWidth)}
      />
      {adornments?.arrow && (
        <path data-edge-direction={id} data-edge-end="target" d="M 0 0 L -11 -5 L -11 5 Z"
          transform={arrowTransform(adornments.arrow)} fill={stroke} opacity={edgeStyle?.opacity ?? 1}
          pointerEvents="none" aria-hidden="true" />
      )}
      {showOrder && (
        <LabelLayer>
          <div
            className="nodrag nopan"
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              transform: `translate(-50%, -50%) translate(${badge?.x ?? labelX}px, ${badge?.y ?? labelY}px)`,
            }}
          >
            <div
              className={`tdag-context-order${active ? ' is-active' : ''}`}
              data-type-surface="edge-order" data-merge-order={mergeIndex + 1} data-context-edge-id={id}
              data-context-source-end={inspectSource || undefined}
              style={{
                color: stroke,
                '--edge-order-scale': edgeDimensionStyles['--edge-order-scale'],
                '--edge-order-offset-x': `${(badge?.normalX ?? 0) * 16}px`,
                '--edge-order-offset-y': `${(badge?.normalY ?? 0) * 16}px`,
              } as CSSProperties}
            >
              {mergeIndex + 1}
            </div>
          </div>
        </LabelLayer>
      )}
      {relation === 'continue' && data?.focusRole === 'path' && (
        // Context Focus feed line: bright dots gliding INSIDE the solid
        // stroke (narrower than it, so the line never reads as dashed —
        // dashed is taken: references)
        <path d={path} className="tdag-flow-ov" fill="none" />
      )}
      {label && (
        <LabelLayer>
          <div
            className="nodrag nopan"
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            <div className="edge-label-content flex flex-col items-center gap-1" data-type-surface="edge-label" data-edge-label-for={id}
              style={{ '--edge-label-scale': edgeDimensionStyles['--edge-label-scale'] } as CSSProperties}>
              {label && (isViewerMode
                ? <span className={annotationClass} data-edge-annotation>{label}</span>
                : <button type="button" onClick={(event) => {
                  event.stopPropagation();
                  const state = useStore.getState();
                  const additive = event.ctrlKey || event.metaKey || event.shiftKey;
                  leaveRegionForObjectPick(additive);
                  if (!additive) state.setSelectedNodeIds([]);
                  state.setEdges(state.edges.map(edge => ({ ...edge, selected: additive ? edge.id === id ? !edge.selected : !!edge.selected : edge.id === id })));
                  requestProperties();
                }}
                  className={annotationClass} data-tooltip={t('edgeEditor.title')} data-edge-annotation>{label}</button>)}
            </div>
          </div>
        </LabelLayer>
      )}
    </g>
  );
}
