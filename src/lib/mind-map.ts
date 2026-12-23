import { create } from 'zustand';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { countTokens, generateId } from '../utils';
import { useI18n } from '../i18n';
import type { ThoughtEdge, ThoughtNode } from '../types';
import { MIND_MAP_COLORS as colors } from './mind-map-colors';
import { nodeRect } from './frames';
import { buildContentNode } from './content';
import { useCanvasEditing } from './canvas-editing';
import { isViewerMode } from './viewer';
import { condenseGuard } from './condense-guard';
import { toast } from './ui-store';
import { layoutMindMap, mindMapBranchIds } from './mind-map-layout';

type Position = { x: number; y: number };
type Layout = 'left' | 'right' | 'both';
export const useTopicEdit = create<{ id: string | null }>(() => ({ id: null }));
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
  return { ...node, width: root ? 214 : 184, height: root ? 62 : 52,
    data: { ...node.data, layoutDirection: 'horizontal', mindMap: { color, ...(root ? { layout: 'right' as const } : {}) } } };
}

function wire(source: string, target: string, branch: boolean, color: string): ThoughtEdge {
  return { id: 'edge-' + generateId(), type: 'smoothstep', source, target,
    data: { isAssociation: true, ...(branch ? { mindMap: true } : {}), createdAt: new Date().toISOString() },
    style: { stroke: color, strokeWidth: branch ? 3 : 2 } };
}

export function createMindMap(at: Position, findRoom = false) {
  if (!editable()) return;
  const s = useStore.getState();
  const root = topic(zh() ? '中心主题' : 'Central topic', { x: at.x - 107, y: at.y - 31 }, '#1E96EB', true);
  // Toolbar clicks look for an open row with space for a first branch.
  // Explicit pointer drops keep the user's chosen location.
  if (findRoom) {
    const rects = s.nodes.filter(n => n.data.stepKind !== 'frame' && !n.hidden).map(nodeRect)
      .filter(r => r.x < root.position.x + 650 && r.x + r.width > root.position.x - 24)
      .sort((a, b) => a.y - b.y);
    for (const r of rects) {
      if (root.position.y < r.y + r.height + 100 && root.position.y + 162 > r.y) root.position.y = r.y + r.height + 100;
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
  const units = Array.from(title).reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
  const root = !edges.some(e => e.data?.mindMap && e.target === id);
  const width = Math.min(380, Math.max(root ? 214 : 184, units * (root ? 11 : 9) + 52));
  const rows = Math.ceil(units * (root ? 11 : 9) / (width - 48));
  const height = (root ? 62 : 52) + Math.max(0, rows - 1) * (root ? 28 : 24);
  commit(nodes.map(n => n !== item ? n : { ...n, width, height, measured: undefined,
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
  const gap = edges.some(e => e.data?.mindMap && e.target === parent.id) ? 110 : 200;
  const left = (parent.data.mindMap?.side ?? proposed.data.mindMap?.side) === 'left';
  const x = left ? source.x - gap - box.width : source.x + source.width + gap;
  let y = source.y + (source.height - box.height) / 2;
  for (const r of obstacles.sort((a, b) => a.y - b.y)) {
    if (r.x < x + box.width + 24 && r.x + r.width + 24 > x
      && y < r.y + r.height + 45 && y + box.height + 45 > r.y) y = r.y + r.height + 45;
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

  const branch = wire(parent.id, child.id, true, color);
  const links = [...edges];
  const after = sibling ? links.findIndex(e => e.data?.mindMap && e.target === id) : -1;
  links.splice(after < 0 ? links.length : after + 1, 0, branch);
  if (at) child.data.mindMap!.side = at.x < parent.position.x ? 'left' : 'right';
  commit(at ? [...next, child] : placeNewBranch(next, edges, links, parent, child), links, child.id);
  useTopicEdit.setState({ id: child.id });
}

export function arrangeTopics(id: string, layout: Layout) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  commit(layoutMindMap(nodes, edges, id, layout), edges, id);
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

// A topic-to-topic drag joins trees or reparents an existing branch. Connections
// to ordinary objects are visual associations and never execute a model.
export function connectTopic(source: string, target: string): boolean {
  const { nodes, edges } = useStore.getState();
  const a = nodes.find(n => n.id === source), b = nodes.find(n => n.id === target);
  if (!a?.data.mindMap && !b?.data.mindMap) return false;
  if (!a || !b || a === b || a.connectable === false || b.connectable === false || !editable() || a.data.stepKind === 'frame' || b.data.stepKind === 'frame'
    || edges.some(e => e.source === source && e.target === target)) return true;
  const branch = !!a.data.mindMap && !!b.data.mindMap;
  if (branch && mindMapBranchIds(edges, target).has(source)) {
    toast('info', zh() ? '不能将上级主题移到自己的分支下' : 'A topic cannot be its own descendant.');
    return true;
  }
  const links = branch ? edges.filter(e => !e.data?.mindMap || e.target !== target) : [...edges];
  links.push(wire(source, target, branch, b.data.mindMap?.color ?? '#62748C'));
  commit(nodes.map(n => branch && n === a && n.data.mindMap?.folded
    ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap, folded: false } } } : n), links, target);
  return true;
}
