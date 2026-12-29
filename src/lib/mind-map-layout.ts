import type { MindMapTopicData, ThoughtEdge, ThoughtNode } from '../types.ts';

type Side = 'left' | 'right';
type Layout = Side | 'both';

// Edge-to-edge spacing in canvas coordinates. Leave more room for the
// long curves joining the central topic to each of its main branches.
const spacingRules = {
  compact: { main: 128, branch: 80, sibling: 36 },
  standard: { main: 200, branch: 110, sibling: 45 },
  relaxed: { main: 256, branch: 152, sibling: 68 },
};

export function topicGaps(spacing: MindMapTopicData['spacing']) {
  return spacingRules[spacing ?? 'standard'];
}

/** Only explicit topic links form a tree. Ordinary DAG edges can cross it. */
function treeIndex(edges: readonly ThoughtEdge[], topics?: Map<string, ThoughtNode>) {
  const parent = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const { source, target, data } of edges) {
    if (data?.mindMap !== true || !source || !target || source === target || parent.has(target)) continue;
    if (topics && (!topics.has(source) || !topics.has(target))) continue;
    parent.set(target, source);
    const list = children.get(source);
    if (list) list.push(target);
    else children.set(source, [target]);
  }
  return { parent, children };
}

function findRoot(parent: Map<string, string>, id: string) {
  // A valid ascent cannot take more steps than there are parent links.
  for (let i = 0; i <= parent.size; i++) {
    const next = parent.get(id);
    if (!next) return id;
    id = next;
  }
  return undefined;
}

// Zustand replaces the edge array on edits. Share its topology across the
// selectors of all visible topics, including while dragging or panning.
const indexes = new WeakMap<readonly ThoughtEdge[], ReturnType<typeof treeIndex>>();
export function mindMapIndex(edges: readonly ThoughtEdge[]) {
  let index = indexes.get(edges);
  if (!index) {
    index = treeIndex(edges);
    indexes.set(edges, index);
  }
  return index;
}

export function mindMapRootId(edges: readonly ThoughtEdge[], topicId: string): string {
  return findRoot(mindMapIndex(edges).parent, topicId) ?? topicId;
}

export function mindMapBranchIds(edges: readonly ThoughtEdge[], topicId: string): Set<string> {
  const { children } = mindMapIndex(edges);
  const ids = new Set([topicId]);
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child);
  }
  return ids;
}

function topicIndex(nodes: readonly ThoughtNode[]) {
  const topics = new Map<string, ThoughtNode>();
  for (const node of nodes) if (node.data.mindMap) topics.set(node.id, node);
  return topics;
}

/** Visit each connected tree once, including descendants hidden by folding.
 * Single topics already have the right footprint for canvas layout. */
export function* mindMapTrees(nodes: readonly ThoughtNode[], edges: readonly ThoughtEdge[]) {
  const topics = topicIndex(nodes);
  if (!topics.size) return;
  const { parent, children } = treeIndex(edges, topics);
  for (const root of children.keys()) {
    if (parent.has(root)) continue;
    const tree = [topics.get(root)!];
    for (const node of tree) {
      for (const id of children.get(node.id) ?? []) tree.push(topics.get(id)!);
    }
    yield tree;
  }
}

/** A folded topic stays visible. Components with no root are ignored so a
 * corrupt cycle cannot permanently hide a whole map. */
export function foldedMindMapIds(nodes: readonly ThoughtNode[], edges: readonly ThoughtEdge[]): Set<string> {
  const hidden = new Set<string>();
  if (!nodes.some(node => node.data.mindMap?.folded)) return hidden;
  const topics = topicIndex(nodes);
  const { parent, children } = treeIndex(edges, topics);
  const order = [...topics.keys()].filter(id => !parent.has(id));
  for (const id of order) {
    const folded = hidden.has(id) || topics.get(id)?.data.mindMap?.folded;
    for (const child of children.get(id) ?? []) {
      if (folded) hidden.add(child);
      order.push(child);
    }
  }
  return hidden;
}

function dimension(size: number | undefined, measured: number | undefined, fallback: number) {
  if (size && Number.isFinite(size) && size > 0) return size;
  return measured && Number.isFinite(measured) && measured > 0 ? measured : fallback;
}

/** Reflow only the requested tree. Measure bottom-up, place top-down. Neither
 * pass recurses, even for large imported chains. Reserve folded branches so
 * changing sides and exporting a full map keep their descendants in place. */
export function layoutMindMap(
  nodes: ThoughtNode[], edges: readonly ThoughtEdge[], topicId: string, layout?: Layout,
): ThoughtNode[] {
  const topics = topicIndex(nodes);
  if (!topics.has(topicId)) return nodes;
  const { parent, children } = treeIndex(edges, topics);
  const rootId = findRoot(parent, topicId);
  if (!rootId) return nodes;
  const root = topics.get(rootId)!;
  if (!Number.isFinite(root.position.x) || !Number.isFinite(root.position.y)) return nodes;
  const mode = layout ?? root.data.mindMap?.layout ?? 'right';
  const gaps = topicGaps(root.data.mindMap?.spacing);
  const branches = (id: string) => children.get(id) ?? [];
  const order = [rootId];
  for (const id of order) for (const child of branches(id)) order.push(child);

  const boxes = new Map<string, { width: number; height: number; span: number }>();
  function stackHeight(ids: string[]) {
    return ids.reduce((sum, id, i) => sum + boxes.get(id)!.span + (i ? gaps.sibling : 0), 0);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const node = topics.get(id)!;
    const width = dimension(node.width, node.measured?.width, 200);
    const height = dimension(node.height, node.measured?.height, 52);
    boxes.set(id, { width, height, span: Math.max(height, stackHeight(branches(id))) });
  }

  const placed = new Map<string, ThoughtNode>();
  placed.set(rootId, layout && root.data.mindMap?.layout !== layout
    ? { ...root, data: { ...root.data, mindMap: { ...root.data.mindMap!, layout } } }
    : root);

  function placeChildren(id: string, ids: string[], side: Side) {
    const { x, y } = placed.get(id)!.position;
    const box = boxes.get(id)!;
    const gap = id === rootId ? gaps.main : gaps.branch;
    let top = y + (box.height - stackHeight(ids)) / 2;
    for (const child of ids) {
      const node = topics.get(child)!;
      const { width, height, span } = boxes.get(child)!;
      const position = {
        x: side === 'left' ? x - gap - width : x + box.width + gap,
        y: top + (span - height) / 2,
      };
      const data = node.data.mindMap?.side === side ? node.data
        : { ...node.data, mindMap: { ...node.data.mindMap!, side } };
      placed.set(child, data === node.data && node.position.x === position.x && node.position.y === position.y
        ? node : { ...node, data, position });
      top += span + gaps.sibling;
    }
  }

  if (mode === 'both') {
    const groups = { left: [] as string[], right: [] as string[] };
    const occupied = { left: 0, right: 0 };
    for (const child of branches(rootId)) {
      const side = occupied.left < occupied.right ? 'left' : 'right';
      groups[side].push(child);
      occupied[side] += boxes.get(child)!.span + gaps.sibling;
    }
    placeChildren(rootId, groups.left, 'left');
    placeChildren(rootId, groups.right, 'right');
  } else {
    placeChildren(rootId, branches(rootId), mode);
  }
  for (let i = 1; i < order.length; i++) {
    const id = order[i];
    placeChildren(id, branches(id), placed.get(id)!.data.mindMap!.side!);
  }
  return nodes.map(node => placed.get(node.id) ?? node);
}
