import type { ThoughtEdge, ThoughtNode } from '../types';
import { translateMovingNodes } from './canvas-alignment-scene';
import type { PromptQueueEntries } from './prompt-queue/canvas-data';

export interface BoundaryTranslation { x: number; y: number; sourceMoves: boolean }
type UpdateBoundary = (offset: BoundaryTranslation | null) => void;

// Each mounted edge owns its path, arrow, hit area and portal labels.
const boundaryUpdates = new WeakMap<SVGGElement, UpdateBoundary>();
export function bindMoveEdge(element: SVGGElement, update: UpdateBoundary) {
  boundaryUpdates.set(element, update);
  return () => { boundaryUpdates.delete(element); };
}

export interface GroupOffset { moving: Set<string>; x: number; y: number }
export function translatedNodes(nodes: ThoughtNode[], { moving, x, y }: GroupOffset) {
  return translateMovingNodes(nodes, moving, { x, y });
}

export function beginSelectionMove(root: Element, originals: ThoughtNode[], graph: { nodes: ThoughtNode[]; edges: ThoughtEdge[]; queueEntries?: PromptQueueEntries },
  projectPositions?: (offset: GroupOffset | null) => void) {
  const moving = new Set(originals.map(node => node.id));
  const translated = new Set<HTMLElement | SVGElement>(root.querySelectorAll<HTMLElement>(
    '[data-selection-resizer], .selection-region, [data-selection-region-grips]'));
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('.react-flow__node[data-id]'))
    .filter(node => moving.has(node.dataset.id!));
  // A culled member may enter the viewport. Let React Flow keep virtualizing
  // from transient world positions in this case, including relative children.
  const project = !!projectPositions && (nodes.length < originals.filter(node => !node.hidden).length
    || graph.nodes.some(node => node.parentId && (moving.has(node.parentId) || moving.has(node.id)))
    || Object.values(graph.queueEntries ?? {}).some(({ dock }) => !dock.collapsed && moving.has(dock.anchor.nodeId)));
  const boundaries: { update: UpdateBoundary; sourceMoves: boolean }[] = [];
  if (!project) {
    for (const node of nodes) translated.add(node);
    const lookup = new Map(graph.edges.map(edge => [edge.id, edge]));
    const internal = new Set<string>();
    for (const element of root.querySelectorAll<SVGGElement>('[data-graph-edge]')) {
      const edge = lookup.get(element.dataset.graphEdge!);
      if (!edge) continue;
      const sourceMoves = moving.has(edge.source), targetMoves = moving.has(edge.target);
      if (sourceMoves && targetMoves) {
        translated.add(element);
        internal.add(edge.id);
      } else if (sourceMoves || targetMoves) {
        const update = boundaryUpdates.get(element);
        if (update) boundaries.push({ update, sourceMoves });
      }
    }
    for (const label of root.querySelectorAll<HTMLElement>('[data-edge-label-for], [data-context-edge-id]')) {
      if (internal.has((label.dataset.edgeLabelFor ?? label.dataset.contextEdgeId)!) && label.parentElement) {
        translated.add(label.parentElement);
      }
    }
  }
  return {
    paint(x: number, y: number) {
      const translate = `${x}px ${y}px`;
      for (const element of translated) element.style.translate = translate;
      if (project) projectPositions?.({ moving, x, y });
      for (const { update, sourceMoves } of boundaries) update({ x, y, sourceMoves });
    },
    clear() {
      for (const element of translated) element.style.removeProperty('translate');
      if (project) projectPositions?.(null);
      for (const { update } of boundaries) update(null);
    },
  };
}
