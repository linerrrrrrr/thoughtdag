import { useLayoutEffect, useRef } from 'react';
import type { InternalNodeUpdate } from '@xyflow/system';
import { useStore as useFlowStore, ViewportPortal } from '@xyflow/react';
import { useT } from '../i18n';
import { rectAnchor, type AlignmentGuide, type Axis } from '../lib/canvas-alignment';
import { useCanvasGeometry } from '../lib/canvas-geometry-session';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

export default function CanvasAlignmentGuides() {
  const root = useFlowStore(state => state.domNode);
  const scale = useFlowStore(state => state.transform[2]);
  const session = useCanvasGeometry(state => state.session?.root === root ? state.session : null);
  const guides = useCanvasGeometry(state => state.guides);
  const singleId = session?.kind === 'resize' && session.members.size === 1 ? session.members.values().next().value : undefined;
  const sizingTopic = useFlowStore(state => !!singleId && !!state.nodeLookup.get(singleId)?.data.mindMap);
  const projectedNodes = useFlowStore(state => session?.kind === 'resize' ? state.nodes : null);
  const updateInternals = useFlowStore(state => state.updateNodeInternals);
  const targets = useRef(new Map<string, InternalNodeUpdate>());
  // React Flow adopts the preview after the graph renders. Measure the new
  // ports together before paint, since its normal observer runs a frame later.
  useLayoutEffect(() => {
    if (!projectedNodes || !session || !useCanvasGeometry.getState().sizes) return;
    const updates = targets.current;
    // Reuse mounted shells during the drag. A virtualized member can leave
    // or re-enter the viewport while a selection is being resized.
    for (const [id, { nodeElement }] of updates) {
      if (!session.members.has(id) || !session.root.contains(nodeElement)) updates.delete(id);
    }
    if (updates.size < session.members.size) {
      for (const nodeElement of session.root.querySelectorAll<HTMLDivElement>('.react-flow__node[data-id]')) {
        const id = nodeElement.dataset.id!;
        if (session.members.has(id)) updates.set(id, { id, nodeElement, force: true });
      }
    }
    if (updates.size) updateInternals(updates);
  }, [session, projectedNodes, updateInternals]);
  const ref = useRef<HTMLDivElement>(null);
  const t = useT();
  useDismissableLayer({ open: !!session, refs: [ref], priority: 10, dismissOnOutside: false,
    restoreFocus: false, onDismiss: () => session?.finish(true) });
  if (!session) return null;
  const pixel = 1 / scale;
  const point = (axis: Axis, coordinate: number, cross: number) => axis === 'x' ? [coordinate, cross] : [cross, coordinate];
  const segment = (a: number[], b: number[], dashed = false) =>
    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} strokeWidth={pixel} strokeDasharray={dashed ? `${4 * pixel} ${3 * pixel}` : undefined} />;
  const render = (guide: AlignmentGuide) => {
    const { axis, kind, value, rect, target, others } = guide;
    const cross = axis === 'x' ? 'y' : 'x';
    if (kind === 'position') {
      const participants = [rect, target.rect, ...others.map(object => object.rect)];
      const start = Math.min(...participants.map(rect => rect[cross])) - 7 * pixel;
      const end = Math.max(...participants.map(rect => rectAnchor(rect, cross, 1))) + 7 * pixel;
      return <g key={axis} data-alignment-axis={axis} data-alignment-kind={kind} data-alignment-target={target.id}>
        {segment(point(axis, value, start), point(axis, value, end), true)}
        {participants.map((rect, index) => {
          const center = rectAnchor(rect, cross, .5), extent = 2.5 * pixel;
          return <g key={index}>{segment(point(axis, value - extent, center), point(axis, value + extent, center))}</g>;
        })}
      </g>;
    }
    return <g key={axis} data-alignment-axis={axis} data-alignment-kind={kind} data-alignment-target={target.id}>
      {[rect, target.rect].map((item, index) => {
        const offset = item[cross] - 8 * pixel;
        const start = item[axis], end = rectAnchor(item, axis, 1);
        const [x, y] = point(axis, rectAnchor(item, axis, .5), offset - 5 * pixel);
        return <g key={index}>
          {segment(point(axis, start, offset), point(axis, end, offset))}
          {segment(point(axis, start, offset - 3 * pixel), point(axis, start, offset + 3 * pixel))}
          {segment(point(axis, end, offset - 3 * pixel), point(axis, end, offset + 3 * pixel))}
          {index === 0 && <g transform={`translate(${x} ${y}) scale(${pixel})`}>
            <text data-alignment-size-label data-type-surface="canvas-screen-tools" className="text-meta" stroke="none"
              fill="currentColor" textAnchor={axis === 'x' ? 'middle' : 'end'}>{t(axis === 'x' ? 'canvas.alignment.equalWidth' : 'canvas.alignment.equalHeight')}</text>
          </g>}
        </g>;
      })}
    </g>;
  };
  return <ViewportPortal><div ref={ref} data-export-omit data-canvas-alignment-guides data-type-surface="canvas-geometry"
    data-topic-size-guide={sizingTopic || undefined}
    aria-hidden="true" className="pointer-events-none absolute text-accent" style={{ zIndex: 'var(--selection-above-graph)' }}>
    {!!guides.length && <svg width="1" height="1" className="overflow-visible" fill="none" stroke="currentColor">{guides.map(render)}</svg>}
  </div></ViewportPortal>;
}
