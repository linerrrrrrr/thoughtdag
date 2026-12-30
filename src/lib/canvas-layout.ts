import { isRunnableKind, type ThoughtEdge, type ThoughtNode } from '../types';
import { isDockedSideTurn, nodeHeight, spatialGraph } from './layout';
import { NODE_CSS_WIDTH } from './constants';
import { frameMembers, isFrameNode, nodeRect, type Rect } from './frames';
import { FRAME_CONTENT_PADDING, FRAME_MIN_WIDTH, FRAME_MIN_HEIGHT } from './frame-sizing';
import type { LayoutProblem, LayoutShape, LayoutSolution } from './layout-model';
import { edgeRelation, isDirectedContextEdge, isStructuralEdge, orderConversationEdges } from './graph';
import { layoutAxisGap, layoutSpacing, rulerLayoutOutset } from './layout-spacing';
import { rulerDisplay } from './overview-ruler';
import { mindMapTrees } from './mind-map-layout';

export interface CanvasLayoutOptions {
  direction: 'vertical' | 'horizontal';
  method: 'manual' | 'chains' | 'layers';
  density: 'compact' | 'standard' | 'relaxed';
  route: 'auto' | 'curve' | 'orthogonal';
}
export type CanvasLayoutError = 'empty-selection' | 'partial-mind-map' | 'mind-map-frame-conflict' | 'cycle' | 'boundary-conflict'
  | 'obstacle-conflict' | 'frame-conflict' | 'layout-failed' | 'stale-layout';
export interface CanvasLayoutResult { nodes: ThoughtNode[]; error?: CanvasLayoutError }

const widthOf = (node: ThoughtNode) => node.width ?? node.measured?.width ?? (isFrameNode(node) ? nodeRect(node).width : NODE_CSS_WIDTH);
const heightOf = (node: ThoughtNode) => isFrameNode(node) ? node.height ?? node.measured?.height ?? 420 : nodeHeight(node);
const compare = (a: ThoughtNode, b: ThoughtNode) => (a.data.createdAt ?? '').localeCompare(b.data.createdAt ?? '') || a.id.localeCompare(b.id);
const round = (value: number) => Math.round(value * 1000) / 1000;
// Only conversation and material shells render a ruler. A Markdown heading
// inside a task or code output must not create a phantom gutter.
const hasRuler = (node: ThoughtNode) => !isFrameNode(node) && !node.data.mindMap && node.data.stepKind !== 'todo'
  && !isRunnableKind(node.data.stepKind) && !node.data.rulerOptions?.hidden && rulerDisplay(node.data).visible.length > 0;

/** Map footprints, previews and fitting use full working sizes, even for
 * folded descendants and cards currently displayed as thumbnails. */
export function canvasLayoutBounds(nodes: ThoughtNode[]): Rect | undefined {
  if (!nodes.length) return;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    if (isDockedSideTurn(node)) continue;
    x = Math.min(x, node.position.x);
    y = Math.min(y, node.position.y);
    right = Math.max(right, node.position.x + widthOf(node));
    bottom = Math.max(bottom, node.position.y + heightOf(node));
  }
  if (x !== Infinity) return { x, y, width: right - x, height: bottom - y };
}

/** Streamed text only invalidates a plan when it changes the footprint. */
export function canvasLayoutInputKey(originals: ThoughtNode[], links: ThoughtEdge[]): string {
  const { nodes, edges } = spatialGraph(originals, links);
  return JSON.stringify([
    nodes.map((node) => [node.id, node.position.x, node.position.y, widthOf(node), heightOf(node),
      nodeRect(node).width, nodeRect(node).height, node.data.stepKind, !!node.data.mindMap,
      node.data.createdAt, node.data.lockAspectRatio, node.data.layoutDirection, node.data.edgeRouteDefault, hasRuler(node)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    edges.map((edge) => [edge.id, edge.source, edge.target,
      edgeRelation(edge), edge.data?.mindMap === true, edge.data?.createdAt]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}

let worker: Worker | undefined;
let requestId = 0;
const pending = new Map<number, (result: LayoutSolution) => void>();
async function solve(problem: LayoutProblem): Promise<LayoutSolution> {
  // Engines load on demand, off the main thread. Node tests use the same core.
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return (await import('./layout-engine')).solveLayout(problem);
  if (!worker) {
    worker = new Worker(new URL('./layout-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; result: LayoutSolution }>) => {
      pending.get(event.data.id)?.(event.data.result); pending.delete(event.data.id);
    };
    worker.onerror = () => {
      for (const resolve of pending.values()) resolve({ error: 'layout-failed' });
      pending.clear(); worker?.terminate(); worker = undefined;
    };
  }
  return new Promise((resolve) => {
    const id = ++requestId; pending.set(id, resolve); worker!.postMessage({ id, problem });
  });
}

/** Freeze the compound graph once. ELK optimizes layers and crossings; VPSC
 * enforces alignment/containment. Engines receive geometry, never content. */
export async function planCanvasLayout(
  originals: ThoughtNode[], links: ThoughtEdge[], options: CanvasLayoutOptions, selectedIds?: string[],
): Promise<CanvasLayoutResult> {
  const { nodes, edges } = spatialGraph(originals, links);
  const fail = (error: CanvasLayoutError): CanvasLayoutResult => ({ nodes: originals, error });
  const scope = new Set(selectedIds ?? nodes.map((node) => node.id));
  if (selectedIds && nodes !== originals) for (const node of originals) if (isDockedSideTurn(node)) scope.delete(node.id);
  const preferences = (node: ThoughtNode) => ({ ...node.data, layoutDirection: options.direction, edgeRouteDefault: options.route });
  if (options.method === 'manual') {
    if (!nodes.some(node => scope.has(node.id) && !isFrameNode(node))) return fail('empty-selection');
    return { nodes: originals.map(node => scope.has(node.id) && !isFrameNode(node) ? { ...node, data: preferences(node) } : node) };
  }
  const allFrames = nodes.filter(isFrameNode);
  const contents = new Map(allFrames.map(frame => [frame.id, new Set(frameMembers(frame, nodes).map(node => node.id))]));
  for (const frame of allFrames.filter(node => scope.has(node.id))) {
    for (const id of contents.get(frame.id)!) scope.add(id);
  }
  // Contract each map to its root for the solver only. A selection cannot
  // move the rest of a tree or pull a branch out of its original frame.
  const maps = new Map<string, Rect & { id: string }>();
  let partialMap = false;
  for (const tree of mindMapTrees(nodes, edges)) {
    const whole = tree.every(node => scope.has(node.id));
    if (!whole && tree.some(node => scope.has(node.id))) {
      partialMap = true;
      for (const node of tree) scope.delete(node.id);
    }
    for (const [frame, members] of contents) {
      if (!whole && !scope.has(frame)) continue;
      const inside = members.has(tree[0].id);
      if (tree.some(node => members.has(node.id) !== inside)) return fail('mind-map-frame-conflict');
    }
    const bounds = { id: tree[0].id, ...canvasLayoutBounds(tree)! };
    for (const node of tree) maps.set(node.id, bounds);
  }
  const representative = (id: string) => maps.get(id)?.id ?? id;
  const units = maps.size ? nodes.filter(node => representative(node.id) === node.id) : nodes;
  const moving = units.filter(node => scope.has(node.id)).sort(compare);
  const cards = moving.filter(node => !isFrameNode(node));
  if (!cards.length && moving.length < 2) return fail(partialMap ? 'partial-mind-map' : 'empty-selection');
  const frames = moving.filter(isFrameNode);
  const fixedFrames = allFrames.filter(frame => !scope.has(frame.id)).sort(compare);
  const ids = new Set(moving.map((node) => node.id));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = new Map<string, string>();
  const smaller = [...frames].sort((a, b) => nodeRect(a).width * nodeRect(a).height - nodeRect(b).width * nodeRect(b).height || compare(a, b));
  for (const node of moving) {
    const containing = smaller.filter((frame) => contents.get(frame.id)!.has(node.id));
    if (!containing.length) continue;
    const first = containing[0];
    // Overlapping sibling frames cannot both own one compound-graph child.
    if (containing.slice(1).some((frame) => !contents.get(frame.id)!.has(first.id))) return fail('frame-conflict');
    parent.set(node.id, first.id);
  }
  const ordered = orderConversationEdges(nodes, edges.filter((edge) => isDirectedContextEdge(edge) && byId.has(edge.source) && byId.has(edge.target)
    && !isFrameNode(byId.get(edge.source)!) && !isFrameNode(byId.get(edge.target)!)));
  // Preserve the original edge ordering and identities. External arrows
  // constrain the entire footprint even when attached to a deep descendant.
  const live = maps.size ? ordered.map(edge => ({
    ...edge, source: representative(edge.source), target: representative(edge.target),
  })) : ordered;
  const structural = live.filter(isStructuralEdge);
  const degree = new Map(cards.map((node) => [node.id, 0]));
  const children = new Map<string, string[]>();
  for (const edge of structural) if (degree.has(edge.source) && degree.has(edge.target)) {
    degree.set(edge.target, degree.get(edge.target)! + 1);
    children.set(edge.source, [...(children.get(edge.source) ?? []), edge.target]);
  }
  const ready = cards.filter((node) => !degree.get(node.id)).map((node) => node.id);
  let visited = 0;
  while (ready.length) {
    const id = ready.pop()!; visited++;
    for (const target of children.get(id) ?? []) { degree.set(target, degree.get(target)! - 1); if (!degree.get(target)) ready.push(target); }
  }
  if (visited !== cards.length) return fail('cycle');
  const owner = new Map<string, ThoughtEdge>();
  for (const edge of structural) if (!owner.has(edge.target)) owner.set(edge.target, edge);
  const firstChildren = new Set<string>();
  const continuation = new Set(structural.filter((edge) => {
    if (owner.get(edge.target) !== edge || firstChildren.has(edge.source)) return false;
    firstChildren.add(edge.source); return true;
  }).map((edge) => edge.id));
  const structuralIds = new Set(structural.map((edge) => edge.id));
  const rulerOutset = rulerLayoutOutset(layoutAxisGap('x', options));
  const shapes: LayoutShape[] = [...units].sort(compare).map((node) => ({
    ...(maps.get(node.id) ?? { id: node.id, ...node.position, width: widthOf(node), height: heightOf(node) }),
    frame: isFrameNode(node),
    rightOutset: rulerOutset && hasRuler(node) ? rulerOutset : undefined,
    parent: parent.get(node.id), fixed: !ids.has(node.id),
    fixedContainers: ids.has(node.id) && fixedFrames.length
      ? fixedFrames.filter(frame => contents.get(frame.id)!.has(node.id)).map(frame => frame.id) : undefined,
    ...(isFrameNode(node) ? { ...(contents.get(node.id)!.size ? { minWidth: FRAME_MIN_WIDTH, minHeight: FRAME_MIN_HEIGHT } : {}),
      aspectRatio: node.data.lockAspectRatio ? widthOf(node) / heightOf(node) : undefined } : {}),
  }));
  const problem: LayoutProblem = { shapes, links: live.filter((edge) => ids.has(edge.source) || ids.has(edge.target)).map((edge) => ({
    id: edge.id, source: edge.source, target: edge.target, structural: structuralIds.has(edge.id), continuation: continuation.has(edge.id),
    auxiliary: edge.data?.isCrossLink ? 'reference' : undefined,
  })), options: { direction: options.direction, method: options.method, ...layoutSpacing[options.density],
    framePadding: FRAME_CONTENT_PADDING } };
  let solution: LayoutSolution;
  try { solution = await solve(problem); } catch { return fail('layout-failed'); }
  if (solution.error || !solution.shapes) return fail(solution.error ?? 'layout-failed');
  const geometry = new Map(solution.shapes.map((shape) => [shape.id, shape]));
  let changed = false;
  const result = originals.map((node) => {
    if (!scope.has(node.id)) return node;
    const map = maps.get(node.id);
    const shape = geometry.get(map?.id ?? node.id)!;
    // Round the shared displacement, never the individual topic offsets.
    const x = map ? node.position.x + round(shape.x - map.x) : round(shape.x);
    const y = map ? node.position.y + round(shape.y - map.y) : round(shape.y);
    const width = round(shape.width), height = round(shape.height);
    const inPlace = Math.abs(node.position.x - x) < 0.01 && Math.abs(node.position.y - y) < 0.01;
    if (inPlace && (!isFrameNode(node) || Math.abs(widthOf(node) - width) < 0.01 && Math.abs(heightOf(node) - height) < 0.01)
      && (isFrameNode(node) || node.data.layoutDirection === options.direction && node.data.edgeRouteDefault === options.route)) return node;
    changed = true;
    return { ...node, position: map && inPlace ? node.position : { x, y }, ...(isFrameNode(node) ? { width, height,
      measured: { ...node.measured, width, height }, style: { ...node.style, width, height } } : { data: preferences(node) }) };
  });
  return { nodes: changed ? result : originals };
}
