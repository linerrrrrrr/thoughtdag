import { create } from 'zustand';
import { flushSync } from 'react-dom';
import { useStore } from '../store';
import { useProjects } from '../store/projects';
import { countTokens, generateId } from '../utils';
import { t, useI18n } from '../i18n';
import type { MindMapTopicData, ThoughtEdge, ThoughtNode } from '../types';
import { replaceTopicParent, topicLinkTargets } from './mind-map-links';
import { MIND_MAP_COLORS as colors } from './mind-map-colors';
import { nodeRect } from './frames';
import { buildContentNode } from './content';
import { useCanvasEditing } from './canvas-editing';
import { isViewerMode } from './viewer';
import { condenseGuard } from './condense-guard';
import { toast } from './ui-store';
import { layoutMindMap, mindMapBranchIds, mindMapIndex, mindMapRootId, topicGaps } from './mind-map-layout';
import { topicBox, topicInsets, topicMinWidth } from './mind-map-geometry';
import { applySelectionGeometry, type NodeGeometryPatch } from './node-geometry';

type Position = { x: number; y: number };
type Layout = 'left' | 'right' | 'both';
export const useTopicEdit = create<{ id: string | null; placed?: string; fitRoot: { id: string; enlarge: boolean } | null }>(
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

export function buildMapTopic(title: string, position: Position, color: string, root: boolean,
  content?: Pick<MindMapTopicData, 'body' | 'research'>): ThoughtNode {
  const node = buildContentNode('markdown', position, { question: title });
  const mindMap: MindMapTopicData = root ? { color, layout: 'right' } : { color };
  if (content?.body) { mindMap.body = content.body; mindMap.bodyFolded = true; }
  if (content?.research) mindMap.research = content.research;
  const box = topicBox(title, root, mindMap);
  return { ...node, width: box.width, measured: box,
    data: { ...node.data, layoutDirection: 'horizontal', mindMap } };
}

export function branchWire(source: string, target: string, color: string): ThoughtEdge {
  return { id: 'edge-' + generateId(), type: 'smoothstep', source, target,
    data: { mindMap: true, isBidirectional: true, createdAt: new Date().toISOString() },
    style: { stroke: color, strokeWidth: 3 } };
}

export function createMindMap(at: Position, findRoom = false) {
  if (!editable()) return;
  const s = useStore.getState();
  const root = buildMapTopic(zh() ? '中心主题' : 'Central topic', at, '#1E96EB', true);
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
  useTopicEdit.setState({ id: root.id, placed: undefined });
}

export function renameTopic(id: string, name: string) {
  const title = name.trim();
  if (!title || !editable()) return;
  const { nodes, edges } = useStore.getState();
  const item = nodes.find(n => n.id === id);
  if (!item?.data.mindMap || item.data.question === title) return;
  commit(renamedTopics(nodes, edges, item, title, useTopicEdit.getState().placed === id), edges);
}

export function renamedTopics(nodes: ThoughtNode[], edges: ThoughtEdge[], item: ThoughtNode, title: string, placed = false) {
  const { id } = item;
  if (!item.data.mindMap || item.data.question === title) return nodes;
  const root = !edges.some(e => e.data?.mindMap && e.target === id);
  const box = topicBox(title, root, item.data.mindMap);
  if (item.data.mindMap.fixedWidth && item.width) box.width = item.width;
  const isolated = root && !edges.some(e => e.source === id || e.target === id);
  // A freshly dropped topic remains centered at the chosen point after naming.
  const centered = isolated || placed;
  const position = centered ? { ...item.position, x: item.position.x + (nodeRect(item).width - box.width) / 2 } : item.position;
  return nodes.map(n => n !== item ? n : { ...n, width: box.width, height: undefined,
    measured: item.data.mindMap?.body || item.data.mindMap?.fixedWidth ? { ...n.measured, width: box.width } : box,
    position,
    data: { ...n.data, question: title, tokenCount: countTokens(title) } });
}

function hasManualPositions(nodes: ThoughtNode[], edges: ThoughtEdge[], id: string) {
  return layoutMindMap(nodes, edges, id).some((node, i) => Math.abs(node.position.x - nodes[i].position.x) > 1
    || Math.abs(node.position.y - nodes[i].position.y) > 1);
}

export function topicLayoutAutomatic(id: string) {
  const { nodes, edges } = useStore.getState();
  return !hasManualPositions(nodes, edges, id);
}

/** Measure the newly rendered body only on an explicit content change.
 * Keep automatic trees spaced in the same undo step and leave hand-placed trees alone. */
function updateBodies(id: string, ids: Set<string>, change: (topic: MindMapTopicData) => MindMapTopicData, publishing?: { auto: boolean }) {
  if (!editable()) return false;
  const { nodes, edges, pushHistory } = useStore.getState();
  const { parent } = mindMapIndex(edges);
  const changed = new Set<string>();
  const next = nodes.map(n => {
    if (!ids.has(n.id) || !n.data.mindMap) return n;
    const mindMap = change(n.data.mindMap);
    if (mindMap === n.data.mindMap) return n;
    changed.add(n.id);
    const width = mindMap.fixedWidth ? n.width : topicBox(n.data.question, !parent.has(n.id), mindMap).width;
    const position = mindMap.side === 'left' && width && n.width
      ? { ...n.position, x: n.position.x + n.width - width } : n.position;
    return { ...n, width, position, measured: { ...n.measured, width }, data: { ...n.data, mindMap } };
  });
  if (!changed.size) return true;
  const auto = publishing?.auto ?? !hasManualPositions(nodes, edges, id);
  if (!publishing) pushHistory();
  flushSync(() => useStore.setState({ nodes: next }));
  if (auto) {
    // Collect visible heights in one layout pass, including for a map-wide toggle.
    const heights = new Map<string, number>();
    for (const el of document.querySelectorAll<HTMLElement>('[data-mindmap-topic][data-node-id]')) {
      const key = el.dataset.nodeId!;
      if (changed.has(key)) heights.set(key, el.offsetHeight);
    }
    const measured = useStore.getState().nodes.map(n => {
      const height = heights.get(n.id);
      return height ? { ...n, measured: { width: n.width, height } } : n;
    });
    useStore.setState({ nodes: layoutMindMap(measured, edges, id) });
  }
  if (!publishing) pushHistory();
  else {
    // A topic has exactly one body. Keep undo for layout, names and other
    // objects without retaining old packages or resurrecting one on redo.
    const state = useStore.getState();
    const live = state.nodes.find(n => n.id === id)!;
    const positions = new Map(state.nodes.map((n, i) => [n.id, { before: nodes[i].position, after: n.position }]));
    const history = state.history.map(snapshot => ({ ...snapshot, nodes: snapshot.nodes.map(node => {
      const moved = positions.get(node.id);
      const position = moved && node.position.x === moved.before.x && node.position.y === moved.before.y
        ? moved.after : node.position;
      if (node.id !== id || !node.data.mindMap) return position === node.position ? node : { ...node, position };
      const mindMap = change(node.data.mindMap);
      if (mindMap.body && node.data.mindMap.bodyFolded) mindMap.bodyFolded = true;
      const width = mindMap.fixedWidth ? node.width : topicBox(node.data.question, !parent.has(id), mindMap).width;
      return { ...node, position, width, measured: live.measured, data: { ...node.data, mindMap } };
    }) }));
    useStore.setState({ history });
  }
  return true;
}

export function saveTopicBody(id: string, body: string, bodyDocument: MindMapTopicData['bodyDocument'], auto: boolean) {
  return updateBodies(id, new Set([id]), topic => ({
    ...topic, body: body || undefined, bodyDocument, figures: undefined, bodyFolded: undefined,
    canvasHeight: body ? topic.canvasHeight : undefined,
  }), { auto });
}

export function foldTopicBody(id: string, folded: boolean, wholeMap = false) {
  const ids = wholeMap ? mindMapBranchIds(useStore.getState().edges, id) : new Set([id]);
  return updateBodies(id, ids, topic => topic.body && !!topic.bodyFolded !== folded ? { ...topic, bodyFolded: folded } : topic);
}

// A drop or an individual drag breaks the automatic spacing. Keep the
// user's positions until they explicitly request a full layout again.
function placeNewBranch(nodes: ThoughtNode[], edges: ThoughtEdge[], links: ThoughtEdge[], parent: ThoughtNode, child: ThoughtNode) {
  const manual = hasManualPositions(nodes, edges, parent.id);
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

/** Shared placement for pointer gestures, agent tools and research rounds.
 * Planning is side-effect free so a complete round can publish atomically. */
export function planChildTopic(nodes: ThoughtNode[], edges: ThoughtEdge[], parent: ThoughtNode, title: string,
  options: Pick<MindMapTopicData, 'body' | 'research'> & { at?: Position; after?: string; label?: string } = {}) {
  const { at } = options;
  const levelOne = !edges.some(e => e.data?.mindMap && e.target === parent.id);
  const index = edges.filter(e => e.data?.mindMap && e.source === parent.id).length;
  const color = levelOne ? colors[(index + 1) % colors.length] : parent.data.mindMap!.color;
  const child = buildMapTopic(title, at ?? parent.position, color, false, options);
  const next = nodes.map(n => n === parent ? { ...n, data: { ...n.data,
    mindMap: { ...parent.data.mindMap!, folded: false } } } : n);

  const branch = branchWire(parent.id, child.id, color);
  if (options.label) branch.data!.label = options.label;
  const links = [...edges];
  const after = options.after ? links.findIndex(e => e.data?.mindMap && e.target === options.after) : -1;
  links.splice(after < 0 ? links.length : after + 1, 0, branch);
  if (at) {
    const box = nodeRect(child);
    child.position = { x: at.x - box.width / 2, y: at.y - box.height / 2 };
    child.data.mindMap!.side = at.x < parent.position.x + nodeRect(parent).width / 2 ? 'left' : 'right';
  }
  return { nodes: at ? [...next, child] : placeNewBranch(next, edges, links, parent, child), edges: links, id: child.id };
}

export function addTopic(id: string, sibling = false, at?: Position) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const parentId = sibling ? edges.find(e => e.data?.mindMap && e.target === id)?.source : id;
  const parent = nodes.find(n => n.id === parentId);
  if (!parent?.data.mindMap) return;
  const child = planChildTopic(nodes, edges, parent, t('map.newTopic'), { at, after: sibling ? id : undefined });
  commit(child.nodes, child.edges, child.id);
  useTopicEdit.setState({ id: child.id, placed: at ? child.id : undefined });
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

/** Fit and any pending inspector fields form a single undo step. */
export function fitTopicWidth(ids: string[], draft?: NodeGeometryPatch) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const selected = new Set(ids);
  const { parent } = mindMapIndex(edges);
  const current = draft ? applySelectionGeometry(nodes, ids, draft) : nodes;
  commit(current.map(n => {
    if (!selected.has(n.id) || !n.data.mindMap) return n;
    const mindMap = { ...n.data.mindMap };
    delete mindMap.fixedWidth;
    const { width } = topicBox(n.data.question, !parent.has(n.id), mindMap);
    if (width === n.width && !n.data.mindMap.fixedWidth) return n;
    return { ...n, width, height: undefined, data: { ...n.data, mindMap } };
  }), edges);
}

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

/** A relationship never changes a branch. The same store guard also handles
 * incoming links from materials and runnable nodes. */
export function associateTopic(id: string, target: string) {
  if (!editable()) return;
  const state = useStore.getState();
  const plan = topicLinkTargets(state.nodes, state.edges, id, 'associate')(target);
  if ('error' in plan) return toast('info', t(`map.${plan.error}`));
  state.addCrossLink(id, target);
}

/** Commit a new independent root and its visual wire in one undo step. */
export function addAssociatedTopic(id: string, at: Position) {
  if (!editable() || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return;
  const { nodes, edges, logEvent } = useStore.getState();
  const source = nodes.find(n => n.id === id);
  if (!source?.data.mindMap || source.connectable === false || source.hidden) return;
  const item = buildMapTopic(t('map.newLinked'), at, source.data.mindMap.color, true);
  const box = nodeRect(item);
  item.position = { x: at.x - box.width / 2, y: at.y - box.height / 2 };
  const link: ThoughtEdge = { id: 'crosslink-' + generateId(), source: id, target: item.id, type: 'smoothstep',
    style: { stroke: 'var(--color-ink-muted)', strokeDasharray: '2 5', strokeWidth: 2 },
    data: { isAssociation: true, createdAt: new Date().toISOString() } };
  commit([...nodes, item], [...edges, link], item.id);
  logEvent('connect', link.id);
  useTopicEdit.setState({ id: item.id, placed: item.id });
}

/** Reassign in one undoable operation. The gesture previews the consequence
 * before release. Independent maps use the same command without a modal. */
export function reparentTopic(id: string, parentId: string) {
  if (!editable()) return;
  const { nodes, edges } = useStore.getState();
  const plan = topicLinkTargets(nodes, edges, id, 'reparent')(parentId);
  if ('error' in plan) return toast('info', t(`map.${plan.error}`));
  if (plan.action !== 'reparent') return;
  const next = replaceTopicParent(nodes, edges, plan, branchWire);
  commit(next.nodes, next.edges, id);
  useStore.getState().logEvent('connect', next.branch.id);
}
