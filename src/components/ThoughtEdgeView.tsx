import { useContext, useMemo, type ReactNode } from 'react';
import { BaseEdge, EdgeLabelRenderer, useStore as useFlowStore, type EdgeProps } from '@xyflow/react';
import { routeEdge } from '../lib/edge-path';
import { CanvasConnectionLayout, CanvasEdgeRouting, StaticEdgeLabels } from '../lib/edge-routing-context';
import { leaveRegionForObjectPick, useCanvasEditing } from '../lib/canvas-editing';
import { isViewerMode } from '../lib/viewer';
import { useT } from '../i18n';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { useStore } from '../store';
import { useContextInspection } from '../lib/context-inspection';
import { edgeAdornments } from '../lib/edge-adornments';
import './ThoughtEdgeView.css';

function LabelLayer({ children }: { children: ReactNode }) {
  const isStatic = useContext(StaticEdgeLabels);
  return isStatic ? <foreignObject className="static-edge-label" data-type-surface="edge-label">{children}</foreignObject>
    : <EdgeLabelRenderer>{children}</EdgeLabelRenderer>;
}

/**
 * Custom edge registered under the 'smoothstep' type name (overrides the
 * built-in, so edges persisted before this component existed pick it up
 * with no migration). Clear connections use the standard whole-span Bezier;
 * blocked curves use a smooth obstacle route, while elbow mode stays
 * orthogonal. Both preserve port directions (see lib/edge-path). Click an edge to select
 * it to edit in the inspector. No floating toolbar covers the route.
 */
export default function ThoughtEdgeView({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
  style, selected, interactionWidth, data,
}: EdgeProps<ThoughtEdge>) {
  const requestProperties = useCanvasEditing((s) => s.requestProperties);
  const routingContext = useContext(CanvasEdgeRouting);
  const fixedPorts = !!useContext(CanvasConnectionLayout);
  const visibleNodes = useFlowStore((s) => s.nodes as ThoughtNode[]);
  const edges = useFlowStore((s) => s.edges as ThoughtEdge[]);
  const zoom = useFlowStore((s) => s.transform[2]);
  const t = useT();
  const inspectedTarget = useContextInspection((state) => state.targetId);
  const activeEdgeId = useContextInspection((state) => state.activeEdgeId);
  const inspecting = inspectedTarget === target;
  const active = inspecting && activeEdgeId === id;
  const isRef = !!data?.isCrossLink;
  const routeMode = data?.route;
  const label = data?.label?.trim();
  const annotationClass = 'max-w-[240px] rounded-tag border border-line bg-card px-2 py-1 text-control text-ink break-words';
  const { path, labelX, labelY } = useMemo(
    () => routeEdge(sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, source, target, visibleNodes, routeMode,
      { edgeId: id, context: routingContext, fixedPorts, ...(!routingContext ? { edges } : {}) }),
    [sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, source, target, visibleNodes, routeMode, id, routingContext, fixedPorts, edges],
  );

  // When selected, force full visibility (overrides the ancestor-dim pass)
  // and thicken the stroke as selection feedback.
  const edgeStyle = selected || active ? { ...style, strokeWidth: 2.5, opacity: 1 }
    : inspecting ? { ...style, opacity: activeEdgeId ? 0.45 : 1 } : style;
  // Follow the canvas scale down to 32%, then keep a thin, proportional
  // screen-space minimum without changing the separate interaction path.
  const strokeScale = Math.max(1, 0.32 / Math.max(zoom, 0.01));
  const baseStrokeWidth = edgeStyle?.strokeWidth;
  const visibleEdgeStyle = strokeScale === 1 ? edgeStyle : {
    ...edgeStyle,
    strokeWidth: typeof baseStrokeWidth === 'number' ? baseStrokeWidth * strokeScale
      : `calc((${baseStrokeWidth ?? 'var(--xy-edge-stroke-width, var(--xy-edge-stroke-width-default, 1))'}) * ${strokeScale})`,
  };

  // Order is inspection information, not a permanent part of the wire.
  const mergeIndex = useMemo(() => {
    if (isRef) return -1;
    const siblings = edges.filter((e) => e.target === target && !e.data?.isCrossLink);
    if (siblings.length < 2) return -1;
    siblings.sort((a, b) => (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
    return siblings.findIndex((e) => e.id === id);
  }, [edges, target, id, isRef]);
  const incoming = useMemo(() => {
    const handle = edges.find(edge => edge.id === id)?.targetHandle;
    return edges.filter(edge => edge.target === target && edge.targetHandle === handle);
  }, [edges, target, id]);
  const incomingIndex = Math.max(0, incoming.findIndex((edge) => edge.id === id));
  const adornments = useMemo(() => edgeAdornments(path, incomingIndex, incoming.length), [path, incomingIndex, incoming.length]);
  const badgeOffset = 16 / Math.max(0.6, zoom);
  const mergeX = adornments ? adornments.badge.x + adornments.badge.normalX * badgeOffset : labelX;
  const mergeY = adornments ? adornments.badge.y + adornments.badge.normalY * badgeOffset : labelY;
  const stroke = edgeStyle?.stroke ?? 'var(--color-accent)';

  return (
    <g data-context-edge-active={active || undefined}>
      <BaseEdge
        path={path}
        style={visibleEdgeStyle}
        interactionWidth={Math.max(interactionWidth ?? 20, 14 / Math.max(zoom, 0.01))}
      />
      {adornments && <path
        data-edge-direction={id}
        d="M 0 0 L -11 -5 L -11 5 Z"
        transform={`translate(${adornments.arrow.x} ${adornments.arrow.y}) rotate(${adornments.arrow.angle}) scale(${adornments.arrow.scale})`}
        fill={stroke} opacity={edgeStyle?.opacity ?? 1} pointerEvents="none" aria-hidden="true"
      />}
      {inspecting && mergeIndex >= 0 && (
        <LabelLayer>
          <div
            className="nodrag nopan"
            style={{
              position: 'absolute',
              pointerEvents: 'none',
              transform: `translate(-50%, -50%) translate(${mergeX}px, ${mergeY}px)`,
            }}
            data-merge-order={mergeIndex + 1}
            data-context-edge-id={id}
          >
            <div className={`tdag-context-order${active ? ' is-active' : ''}`} data-type-surface="edge-order" style={{ color: stroke }}>
              {mergeIndex + 1}
            </div>
          </div>
        </LabelLayer>
      )}
      {data?.focusRole === 'path' && (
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
              pointerEvents: isViewerMode ? 'none' : 'all',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            <div className="edge-label-content flex flex-col items-center gap-1" data-type-surface="edge-label">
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
