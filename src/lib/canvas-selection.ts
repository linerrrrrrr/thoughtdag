import type { ThoughtEdge, ThoughtNode } from '../types';
import type { NodeSlice } from '../store/types';
import { savedDocxRulerEdges } from './docx-ruler-data';
import { frameMembers, isFrameNode, nodeRect, nodesRect, type Rect } from './frames';

export type SelectionKind = 'nodes' | 'edges' | 'frames';
export type SelectionTarget = SelectionKind | 'spatial';
export type SelectionCandidates = Record<SelectionKind, string[]>;

/** Joint selection always excludes crossing links. */
export function targetIds(candidates: SelectionCandidates, target: SelectionTarget) {
  return target === 'spatial' ? [...candidates.nodes, ...candidates.frames] : candidates[target];
}

export type CanvasFragment = { nodes: ThoughtNode[]; edges: ThoughtEdge[] };

export function withSelection<T extends { id: string; selected?: boolean }>(items: T[], selected: ReadonlySet<string> | null): T[] {
  let result = items;
  for (const [index, item] of items.entries()) {
    const next = selected?.has(item.id) ?? false;
    if (!!item.selected === next) continue;
    if (result === items) result = items.slice();
    result[index] = { ...item, selected: next };
  }
  return result;
}

type InsertionSelection = Pick<NodeSlice, 'selectedNodeId' | 'selectedNodeIds' | 'edges'>;

/** A delayed file read must not take over a newer selection. */
export function insertionSelectionKey(state: InsertionSelection) {
  const edges = state.edges.filter(edge => edge.selected).map(edge => edge.id);
  return state.selectedNodeId || state.selectedNodeIds?.length || edges.length
    ? JSON.stringify([state.selectedNodeId, state.selectedNodeIds, edges]) : null;
}

/** Publish the inserted card and its selection together. A new turn or duplicate
 * can still become active without opening selection controls on an empty pick. */
export function graphAfterInsertion(state: InsertionSelection, id: string, nodes: ThoughtNode[], edges: ThoughtEdge[],
  { initialSelection, activate = false }: { initialSelection?: string | null; activate?: boolean } = {}) {
  const follow = initialSelection === undefined
    ? state.selectedNodeId || state.selectedNodeIds?.length || state.edges.some(edge => edge.selected)
    : initialSelection && initialSelection === insertionSelectionKey(state);
  if (!follow) return { nodes, edges, ...(activate && { selectedNodeId: id }) };
  return {
    nodes: withSelection(nodes, new Set([id])), edges: withSelection(edges, null),
    selectedNodeId: id, selectedNodeIds: [id],
  };
}

export function hasSelectionModifier(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>) {
  return event.ctrlKey || event.metaKey || event.shiftKey;
}

/** Edge labels and queue controls identify their owners at the hit target. */
export function canvasObjectTarget(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest<HTMLElement | SVGElement>('.react-flow__node[data-id], .react-flow__edge[data-id], [data-edge-label-for], [data-queue-owner]')
    : null;
}

/** Capture the selected nodes and the saved endpoints of their internal connections. */
export function canvasSelectionFragment(nodes: ThoughtNode[], edges: ThoughtEdge[], nodeIds: string[]): CanvasFragment {
  const selected = new Set(nodeIds);
  const originals = nodes.filter(node => selected.has(node.id));
  const internal = edges.filter(edge => selected.has(edge.source) && selected.has(edge.target));
  return { nodes: originals, edges: savedDocxRulerEdges(originals, internal) };
}

/** Keep the selection through a pan. A stationary pane click settles in onPaneClick. */
export function isCanvasPanTarget(target: EventTarget | null): boolean {
  return target instanceof Element && (!!target.closest('.react-flow__controls-pan')
    || target.matches('.react-flow__pane.draggable:not(.selection)'));
}

/** Keep the source selection until the creation command succeeds or is cancelled. */
export function isNodeCreationTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(
    '[data-content-palette] button:not([data-canvas-ask], [data-creation-settings]), ' +
    '[data-canvas-files-entry], [data-canvas-files-panel], [data-canvas-file-menu], [data-canvas-file-apps]');
}

function selectedSpatialObjects(nodes: ThoughtNode[], nodeIds: Set<string>, frameIds = nodeIds) {
  const content: ThoughtNode[] = [], frames: ThoughtNode[] = [];
  for (const node of nodes) {
    if (node.hidden || node.selectable === false) continue;
    if (isFrameNode(node)) {
      if (frameIds.has(node.id)) frames.push(node);
    } else if (nodeIds.has(node.id)) content.push(node);
  }
  return { nodes: content, frames };
}

/** Rendering nodes are storage carriers; frames are a separate product type. */
export function partitionSpatialSelection(nodes: ThoughtNode[], ids: string[]) {
  const selected = selectedSpatialObjects(nodes, new Set(ids));
  return { nodeIds: selected.nodes.map(node => node.id), frameIds: selected.frames.map(frame => frame.id) };
}

export type CanvasSelection = {
  nodes: ThoughtNode[];
  frames: ThoughtNode[];
  edges: ThoughtEdge[];
  hasSelectionContext: boolean;
};

/** A confirmed marquee retains its target even when that type has no hits. */
export function resolveCanvasSelection(nodes: ThoughtNode[], edges: ThoughtEdge[], selectedIds: string[], activeTarget: SelectionTarget | null): CanvasSelection {
  const spatial = selectedSpatialObjects(nodes, new Set(selectedIds));
  const selectedNodes = activeTarget === 'edges' || activeTarget === 'frames' ? [] : spatial.nodes;
  const frames = activeTarget === 'edges' || activeTarget === 'nodes' ? [] : spatial.frames;
  const selectedEdges = !activeTarget || activeTarget === 'edges'
    ? edges.filter(edge => edge.selected && !edge.hidden && edge.selectable !== false) : [];
  return { nodes: selectedNodes, frames, edges: selectedEdges,
    hasSelectionContext: activeTarget !== null || selectedNodes.length + frames.length + selectedEdges.length > 0 };
}

/** Marquees find fully enclosed spatial objects before classifying them. */
export function enclosedSelection(nodes: ThoughtNode[], rect: Rect, baseIds: string[] = []): string[] {
  const enclosed = new Set(nodes.filter(node => {
    if (node.hidden || node.selectable === false) return false;
    const bounds = nodeRect(node);
    return bounds.x >= rect.x && bounds.y >= rect.y
      && bounds.x + bounds.width <= rect.x + rect.width
      && bounds.y + bounds.height <= rect.y + rect.height;
  }).map(node => node.id));
  const base = new Set(baseIds);
  return nodes.filter(node => base.has(node.id) || enclosed.has(node.id)).map(node => node.id);
}

type Point = { x: number; y: number };
export type EdgeSelectionPath = { id: string; points: Point[] };

/** The confirmed area keeps all three candidate sets, including empty types. */
export type RegionMembers = { nodeIds: string[]; edgeIds: string[]; frameIds: string[] };
export type SelectionRegion = RegionMembers & { rect: Rect; base?: RegionMembers };

/** A node marquee moves its captured nodes and frames. The gesture expands
 * linked contents from these roots at drag start. Connections follow their endpoints. */
export function selectionMoveRoots<T>(spatial: { nodes: T[]; frames: T[] }, target: SelectionTarget | null): T[] {
  if (target === 'edges') return [];
  if (target === 'frames') return spatial.frames;
  return spatial.frames.length ? [...spatial.nodes, ...spatial.frames] : spatial.nodes;
}

export function resolveSelectionGeometry(nodes: ThoughtNode[], pickedIds: string[], region: SelectionRegion | null, target: SelectionTarget) {
  const ids = new Set(region?.nodeIds ?? pickedIds);
  const spatial = selectedSpatialObjects(nodes, ids, region ? new Set(region.frameIds) : ids);
  const move = selectionMoveRoots(spatial, region ? target : null);
  return { move, resize: region && target === 'nodes' ? spatial.nodes : move };
}

const SELECTION_PADDING_PX = 8;

/** Only explicit multi-picks get a fitted outline. A drawn range already owns its whitespace. */
export function fittedSelectionBounds(picked: ThoughtNode[], zoom: number): Rect | undefined {
  if (picked.length < 2) return;
  const bounds = nodesRect(picked)!;
  const padding = SELECTION_PADDING_PX / zoom;
  return {
    x: bounds.x - padding, y: bounds.y - padding,
    width: bounds.width + 2 * padding, height: bounds.height + 2 * padding,
  };
}

/** Size edits keep the captured range and members. A rigid move carries the marquee. */
export function selectionDisplacement(before: ThoughtNode[], after: ThoughtNode[], selectedIds: string[],
  { resizeIds = selectedIds }: { resizeIds?: string[] } = {}): Point | null {
  if (before.length !== after.length) return null;
  const resizable = new Set(resizeIds);
  const moved = new Set<string>();
  let resized = false;
  let displacement: Point | undefined;
  for (let i = 0; i < after.length; i++) {
    const previous = before[i], next = after[i];
    if (previous === next) continue;
    if (previous.id !== next.id) return null;
    const overviewChanged = previous.data.overviewResizeHeight !== next.data.overviewResizeHeight;
    const widthChanged = previous.width !== next.width;
    const heightBefore = overviewChanged ? previous.data.overviewResizeHeight : previous.height;
    const heightAfter = overviewChanged ? next.data.overviewResizeHeight : next.height;
    const sizeChanged = widthChanged || heightBefore !== heightAfter || previous.height !== next.height;
    if (sizeChanged) {
      if (!resizable.has(next.id)) return null;
      resized = true;
    }
    const x = next.position.x - previous.position.x, y = next.position.y - previous.position.y;
    if (!x && !y) continue;
    // Moving a leading edge changes position as well as size. Only a drag of
    // the whole object should translate the saved marquee. An auto dimension
    // can be absent again after undo, before the DOM remeasures the node.
    if (sizeChanged
      && (!x || widthChanged && (previous.width == null || next.width == null || Math.abs(x + next.width - previous.width) < 1e-6))
      && (!y || heightBefore !== heightAfter && (heightBefore == null || heightAfter == null || Math.abs(y + heightAfter - heightBefore) < 1e-6))) continue;
    if (!displacement) displacement = { x, y };
    else if (Math.abs(displacement.x - x) > 1e-6 || Math.abs(displacement.y - y) > 1e-6) return null;
    moved.add(next.id);
  }
  if (!displacement) return { x: 0, y: 0 };
  if (resized) return null;
  return selectedIds.length && selectedIds.every(id => moved.has(id)) ? displacement : null;
}

/** Drawing and resizing a marquee use the same measured objects and rendered routes. */
export function measureSelectionRegion(nodes: ThoughtNode[], rect: Rect, paths: EdgeSelectionPath[], screenRect: Rect, base?: RegionMembers): SelectionRegion {
  const { nodeIds, frameIds } = partitionSpatialSelection(nodes, enclosedSelection(nodes, rect, base && [...base.nodeIds, ...base.frameIds]));
  const edgeIds = intersectingEdgeSelection(paths, screenRect, base?.edgeIds);
  return base ? { rect, nodeIds, frameIds, edgeIds, base } : { rect, nodeIds, frameIds, edgeIds };
}

/** Resolve the captured candidates against the live graph before counting or selecting them. */
export function regionCandidates(region: RegionMembers, nodes: ThoughtNode[], edges: ThoughtEdge[]): SelectionCandidates {
  const spatial = selectedSpatialObjects(nodes, new Set(region.nodeIds), new Set(region.frameIds));
  const edgeIds = new Set(region.edgeIds);
  return {
    nodes: spatial.nodes.map(node => node.id),
    frames: spatial.frames.map(frame => frame.id),
    edges: edges.filter(edge => edgeIds.has(edge.id) && !edge.hidden && edge.selectable !== false).map(edge => edge.id),
  };
}

/** Use the confirmed marquee's frame hits for layout without changing the
 * active node selection. An additive marquee can include several rectangles. */
export function layoutSelectionIds(nodes: ThoughtNode[], selectedIds: string[], target: SelectionTarget, region: SelectionRegion | null): string[] {
  if (target !== 'nodes' || !region?.frameIds.length || !selectedIds.length) return selectedIds;
  const selected = new Set(selectedIds);
  if (region.nodeIds.length !== selected.size || !region.nodeIds.every(id => selected.has(id))) return selectedIds;
  const candidates = new Set(region.frameIds);
  const frames = nodes.filter(node => candidates.has(node.id) && isFrameNode(node) && !node.hidden && node.selectable !== false);
  const available = new Set([...selected, ...frames.map(frame => frame.id)]);
  // Arranging a frame also moves its contents, including nested frames.
  // A hidden or otherwise unselected member must stay outside this operation.
  const included = frames.filter(frame => frameMembers(frame, nodes).every(member => available.has(member.id)));
  return included.length ? [...selectedIds, ...included.map(frame => frame.id)] : selectedIds;
}

/** Sample the rendered route once per marquee, including curves and detours. */
export function snapshotEdgeSelectionPaths(root: Element, edges?: ThoughtEdge[]): EdgeSelectionPath[] {
  const selectable = edges && new Set(edges.filter(edge => !edge.hidden && edge.selectable !== false).map(edge => edge.id));
  return [...root.querySelectorAll<SVGGElement>('.react-flow__edge')].flatMap(group => {
    const path = group.querySelector<SVGPathElement>('.react-flow__edge-path');
    const id = group.getAttribute('data-id');
    const matrix = path?.getScreenCTM();
    if (!path || !id || !matrix || (selectable && !selectable.has(id))) return [];
    const length = path.getTotalLength();
    const count = Math.max(1, Math.ceil(length * Math.hypot(matrix.a, matrix.b) / 6));
    const points = Array.from({ length: count + 1 }, (_, index) => {
      const point = path.getPointAtLength(length * index / count).matrixTransform(matrix);
      return { x: point.x, y: point.y };
    });
    return [{ id, points }];
  });
}

/** Any visible part of a line crossing the rectangle is selectable. */
export function intersectingEdgeSelection(paths: EdgeSelectionPath[], rect: Rect, base: string[] = []): string[] {
  const selected = new Set(base);
  for (const { id, points } of paths) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      let low = 0, high = 1;
      for (const axis of ['x', 'y'] as const) {
        const delta = b[axis] - a[axis];
        const min = rect[axis], max = min + (axis === 'x' ? rect.width : rect.height);
        if (delta === 0) { if (a[axis] < min || a[axis] > max) high = -1; }
        else {
          const t1 = (min - a[axis]) / delta, t2 = (max - a[axis]) / delta;
          low = Math.max(low, Math.min(t1, t2)); high = Math.min(high, Math.max(t1, t2));
        }
      }
      if (low <= high) { selected.add(id); break; }
    }
  }
  return [...selected];
}
