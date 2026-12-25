import { create } from 'zustand';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { countTokens, generateId } from '../utils';
import { useI18n } from '../i18n';
import type { MindMapTopicData, ThoughtEdge, ThoughtNode } from '../types';
import { MIND_MAP_COLORS as colors } from './mind-map-colors';
import { nodeRect } from './frames';
import { applySelectionGeometry, type NodeGeometryPatch } from './node-geometry';
import { buildContentNode } from './content';
import { useCanvasEditing } from './canvas-editing';
import { isViewerMode } from './viewer';
import { condenseGuard } from './condense-guard';
import { toast } from './ui-store';
import { layoutMindMap, mindMapBranchIds, mindMapIndex, mindMapRootId, topicGaps } from './mind-map-layout';
import { topicBox, topicInsets, topicMinWidth } from './mind-map-geometry';

type Position = { x: number; y: number };
type Layout = 'left' | 'right' | 'both';
export const useTopicEdit = create<{ id: string | null; fitRoot: { id: string; enlarge: boolean } | null }>(
  () => ({ id: null, fitRoot: null }));
const zh = () => useI18n.getState().lang === 'zh';

function editable() {
  return !isViewerMode && !useProjects.getState().switching && !useCanvasEditing.getState().layoutPreview && !condenseGuard();
}

function commit(nodes: ThoughtNode[], edges: ThoughtEdge[], select?: string) {
  const s = useStore.getState();
  if (select) useCanvasEditing.getState().setSelectionRegion(null);
  s.pushHistory();
  useStore.setState({
    nodes: select ? nodes.map(n => !!n.selected === (n.id === select) ? n : { ...n, selected: n.id === select }) : nodes,
    edges: select ? edges.map(e => e.selected ? { ...e, selected: false } : e) : edges,
    ...(select ? { selectedNodeId: select, selectedNodeIds: [select] } : {}),
  });
  useStore.getState().pushHistory();
}

function topic(title: string, position: Position, color: string, root: boolean): ThoughtNode {
  const node = buildContentNode('markdown', position, { question: title });
  const mindMap: MindMapTopicData = root ? { color, layout: 'right' } : { color };
  const box = topicBox(title, root, mindMap);
  return { ...node, width: box.width, measured: box,
    data: { ...node.data, layoutDirection: 'horizontal', mindMap } };
}

function branchWire(source: string, target: string, color: string): ThoughtEdge {
  return { id: 'edge-' + generateId(), type: 'smoothstep', source, target,
    data: { mindMap: true, isBidirectional: true, createdAt: new Date().toISOString() },
    style: { stroke: color, strokeWidth: 3 } };
}

export function createMindMap(at: Position, findRoom = false) {
  if (!editable()) return;
  const s = useStore.getState();
  const root = topic(zh() ? '中心主题' : 'Central topic', at, '#1E96EB', true);
  const box = nodeRect(root);
  root.position = { x: at.x - box.width / 2, y: at.y - box.height / 2 };
  // Toolbar clicks look for an open row with space for a first branch.
  // Explicit pointer drops keep the user's chosen location.
  if (findRoom) {
    const rects = s.nodes.filter(n => n.data.stepKind !== 'frame' && !n.hidden).map(nodeRect)
      .filter(r => r.x < root.position.x + 650 && r.x + r.width > root.position.x - 24)
      .sort((a, b) => a.y - b.y);
    for (const r of rects) {
      if (root.position.y < r.y + r.height + 100 && root.position.y + box.height + 100 > r.y) root.position.y = r.y + r.height + 100;
    }
  }
  commit([...s.nodes, root], s.edges, root.id);
  useTopicEdit.setState({ id: root.id });
}

export function renameTopic(id: string, name: string) {
  const title = name.trim();
  if (!title || !editable()) return;
  const { nodes, edges } = useStore.getState();
  const item = nodes.find(n => n.id === id);
  if (!item?.data.mindMap || item.data.question === title) return;
  const root = !edges.some(e => e.data?.mindMap && e.target === id);
  const box = topicBox(title, root, item.data.mindMap);
  const isolated = root && !edges.some(e => e.source === id || e.target === id);
  // A freshly dropped topic remains centered at the chosen point after naming.
  const position = isolated ? { ...item.position, x: item.position.x + (nodeRect(item).width - box.width) / 2 } : item.position;
  commit(nodes.map(n => n !== item ? n : { ...n, width: box.width, height: undefined, measured: box,
    position,
    data: { ...n.data, question: title, tokenCount: countTokens(title) } }), edges);
}

// A drop or an individual drag breaks the automatic spacing. Keep the
// user's positions until they explicitly request a full layout again.
function placeNewBranch(nodes: ThoughtNode[], edges: ThoughtEdge[], links: ThoughtEdge[], parent: ThoughtNode, child: ThoughtNode) {
  const arranged = layoutMindMap(nodes, edges, parent.id);
  const manual = arranged.some((node, i) => Math.abs(node.position.x - nodes[i].position.x) > 1
    || Math.abs(node.position.y - nodes[i].position.y) > 1);
  const next = layoutMindMap([...nodes, child], links, parent.id);
  const proposed = next[next.length - 1];
  const box = nodeRect(proposed);
  const obstacles = nodes.filter(n => n.data.stepKind !== 'frame').map(n => ({ ...nodeRect(n), topic: !!n.data.mindMap }));
  if (!manual && !obstacles.some(r => {
    // Existing topics are already accounted for in the automatic layout.
    return r.x < box.x + box.width && r.x + r.width > box.x
      && r.y < box.y + box.height && r.y + r.height > box.y && !r.topic;
  })) return next;

  const source = nodeRect(parent);
  const rootId = mindMapRootId(edges, parent.id);
  const gaps = topicGaps(nodes.find(n => n.id === rootId)?.data.mindMap?.spacing);
  const gap = rootId === parent.id ? gaps.main : gaps.branch;
  const left = (parent.data.mindMap?.side ?? proposed.data.mindMap?.side) === 'left';
  const x = left ? source.x - gap - box.width : source.x + source.width + gap;
  let y = source.y + (source.height - box.height) / 2;
  for (const r of obstacles.sort((a, b) => a.y - b.y)) {
    if (r.x < x + box.width + 24 && r.x + r.width + 24 > x
      && y < r.y + r.height + gaps.sibling && y + box.height + gaps.sibling > r.y) y = r.y + r.height + gaps.sibling;
  }
  return [...nodes, { ...proposed, position: { x, y } }];
}

export function addTopic(id: string, sibling = false, at?: Position) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const parentId = sibling ? edges.find(e => e.data?.mindMap && e.target === id)?.source : id;
  const parent = nodes.find(n => n.id === parentId);
  if (!parent?.data.mindMap) return;
  const levelOne = !edges.some(e => e.data?.mindMap && e.target === parent.id);
  const index = edges.filter(e => e.data?.mindMap && e.source === parent.id).length;
  const color = levelOne ? colors[(index + 1) % colors.length] : parent.data.mindMap.color;
  const child = topic(zh() ? '分支主题' : 'New topic', at ?? parent.position, color, false);
  const next = nodes.map(n => n === parent ? { ...n, data: { ...n.data,
    mindMap: { ...parent.data.mindMap!, folded: false } } } : n);

  const branch = branchWire(parent.id, child.id, color);
  const links = [...edges];
  const after = sibling ? links.findIndex(e => e.data?.mindMap && e.target === id) : -1;
  links.splice(after < 0 ? links.length : after + 1, 0, branch);
  if (at) {
    const box = nodeRect(child);
    child.position = { x: at.x - box.width / 2, y: at.y - box.height / 2 };
    child.data.mindMap!.side = at.x < parent.position.x ? 'left' : 'right';
  }
  commit(at ? [...next, child] : placeNewBranch(next, edges, links, parent, child), links, child.id);
  useTopicEdit.setState({ id: child.id });
}

export function arrangeTopics(id: string, layout: Layout, spacing?: MindMapTopicData['spacing']) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const root = mindMapRootId(edges, id);
  const updated = spacing ? nodes.map(n => n.id === root && n.data.mindMap && n.data.mindMap.spacing !== spacing
    ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, spacing } } } : n) : nodes;
  commit(layoutMindMap(updated, edges, id, layout), edges);
  useTopicEdit.setState({ fitRoot: { id: root, enlarge: false } });
}

type TopicStylePatch = Partial<Pick<MindMapTopicData, 'size' | 'shape' | 'filled' | 'color' | 'paddingX' | 'paddingY'>>;

/** Inspector edits target the actual picks. The toolbar still colors a whole branch. */
export function formatTopics(ids: string[], change: TopicStylePatch | ((topic: MindMapTopicData) => TopicStylePatch)) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const selected = new Set(ids);
  const next = nodes.map(n => {
    if (!selected.has(n.id) || !n.data.mindMap) return n;
    const patch = typeof change === 'function' ? change(n.data.mindMap) : change;
    const mindMap = { ...n.data.mindMap, ...patch };
    const delta = patch.paddingX === undefined ? 0 : patch.paddingX - (n.data.mindMap.paddingX ?? topicInsets.x);
    const width = delta ? Math.max(topicMinWidth, (n.width ?? nodeRect(n).width) + 2 * delta) : n.width;
    return { ...n, width, height: undefined, data: { ...n.data, mindMap } };
  });
  const color = typeof change === 'function' ? undefined : change.color;
  const links = color ? edges.map(e => e.data?.mindMap && selected.has(e.target)
    ? { ...e, style: { ...e.style, stroke: color } } : e) : edges;
  commit(next, links);
}

/** Fit each title and settle any pending coordinates in the same undo step. */
export function fitTopicWidths(ids: string[], draft?: NodeGeometryPatch) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const selected = new Set(ids);
  const { parent } = mindMapIndex(edges);
  const current = draft ? applySelectionGeometry(nodes, ids, draft) : nodes;
  commit(current.map(node => {
    if (!selected.has(node.id) || !node.data.mindMap) return node;
    const { width } = topicBox(node.data.question, !parent.has(node.id), node.data.mindMap);
    return { ...node, width, height: undefined };
  }), edges);
}

export function foldTopic(id: string) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  if (!edges.some(e => e.data?.mindMap && e.source === id)) return;
  commit(nodes.map(n => n.id === id && n.data.mindMap
    ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, folded: !n.data.mindMap.folded } } } : n), edges, id);
}

export function detachTopic(id: string) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  commit(nodes, edges.filter(e => !(e.target === id && e.data?.mindMap)), id);
}

export function tintTopic(id: string, color: string) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const branch = mindMapBranchIds(edges, id);
  commit(nodes.map(n => branch.has(n.id) && n.data.mindMap
    ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, color } } } : n),
    edges.map(e => e.data?.mindMap && branch.has(e.target) ? { ...e, style: { ...e.style, stroke: color } } : e));
}

// Only topic-to-topic drags change the hierarchy. Other wires go through
// addCrossLink so they keep their exact chapter or highlight origin.
export function connectTopic(source: string, target: string): boolean {
  const { nodes, edges } = useStore.getState();
  const a = nodes.find(n => n.id === source), b = nodes.find(n => n.id === target);
  if (!a?.data.mindMap || !b?.data.mindMap) return false;
  if (a === b || a.connectable === false || b.connectable === false || !editable() || a.data.stepKind === 'frame' || b.data.stepKind === 'frame'
    || edges.some(e => e.source === source && e.target === target)) return true;
  if (mindMapBranchIds(edges, target).has(source)) {
    toast('info', zh() ? '不能将上级主题移到自己的分支下' : 'A topic cannot be its own descendant.');
    return true;
  }
  const links = edges.filter(e => !e.data?.mindMap || e.target !== target);
  links.push(branchWire(source, target, b.data.mindMap.color));
  commit(nodes.map(n => n === a && n.data.mindMap?.folded
    ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, folded: false } } } : n), links, target);
  return true;
}
