import type { CanvasStore } from '../../store/canvas-sessions';
import { getCanvasStore } from '../../store/canvas-sessions';
import { useProjects } from '../../store/projects';
import type { MindMapTopicData, ThoughtEdge, ThoughtNode } from '../../types';
import { generateId } from '../../utils';
import { useCanvasEditing } from '../canvas-editing';
import { useCanvasGeometry } from '../canvas-geometry-session';
import { placeNewNodes } from '../layout';
import { buildMapTopic, branchWire, planChildTopic, renamedTopics, useTopicEdit } from '../mind-map';
import { useTopicBodyEdit } from '../mind-map-editing';
import { layoutMindMap, mindMapBranchIds, mindMapIndex, mindMapRootId } from '../mind-map-layout';
import { replaceTopicParent, topicLinkTargets } from '../mind-map-links';
import { useUiStore } from '../ui-store';
import { isViewerMode } from '../viewer';
import type { Mark } from './round';
import type { LineagePlan } from './interchange';

type Graph = { nodes: ThoughtNode[]; edges: ThoughtEdge[] };
type Content = { title: string; body?: string };
export type TopicOperation =
  | ({ action: 'create'; at: ThoughtNode['position'] } & Content)
  | ({ action: 'add'; parent: string; label?: string; research?: MindMapTopicData['research'] } & Content)
  | { action: 'lineage'; id: string; plan: LineagePlan }
  | { action: 'rename'; id: string; title: string }
  | { action: 'fold'; id: string; folded: boolean }
  | { action: 'mark'; id: string; mark?: Mark }
  | { action: 'associate' | 'reparent'; id: string; target: string }
  | { action: 'arrange'; id: string; layout: NonNullable<MindMapTopicData['layout']> };

export function currentTopic(graph: Graph, id: string) {
  const node = graph.nodes.find(item => item.id === id);
  if (!node?.data.mindMap || node.data.archived || node.data.stepKind !== 'markdown') {
    throw new Error('Topic is no longer available.');
  }
  return node;
}

/** A deep result may be hidden behind more than one folded topic. Reveal
 * only its ancestor path, preserving collapsed siblings and body settings. */
export function locateTopic(store: CanvasStore, canvasId: string, id: string) {
  const graph = store.getState();
  currentTopic(graph, id);
  const { parent } = mindMapIndex(graph.edges);
  const path = new Set<string>();
  for (let at = parent.get(id); at && !path.has(at); at = parent.get(at)) path.add(at);
  const hiddenBy = graph.nodes.filter(node => path.has(node.id) && node.data.mindMap?.folded);
  if (hiddenBy.length) {
    applyTopicOperations(store, canvasId, hiddenBy.map(node => ({ action: 'fold', id: node.id, folded: false })));
  }
  useTopicEdit.setState({ fitRoot: { id, enlarge: true } });
}

export function requireEditableMap(store: CanvasStore, canvasId: string, id?: string) {
  const project = useProjects.getState();
  const editing = useCanvasEditing.getState();
  const graph = store.getState();
  if (isViewerMode || getCanvasStore(canvasId) !== store || project.switching || project.activeId !== canvasId
    || editing.layoutBusy || editing.layoutPreview || useCanvasGeometry.getState().session
    || useUiStore.getState().condenseRun.status === 'building') throw new Error('Canvas edits are currently locked.');
  if (!id) return;
  const branch = mindMapBranchIds(graph.edges, mindMapRootId(graph.edges, id));
  const title = useTopicEdit.getState().id;
  const body = useTopicBodyEdit.getState().session;
  if ((title && branch.has(title)) || (body?.projectId === canvasId && branch.has(body.id))
    || graph.nodes.some(node => branch.has(node.id) && (node.dragging || node.resizing || node.data.isEditing
      || node.draggable === false || node.connectable === false))) {
    throw new Error('Finish the current topic edit or unlock the map first.');
  }
}

function apply(graph: Graph, operation: Exclude<TopicOperation, { action: 'lineage' }>): Graph & { id?: string } {
  const { nodes, edges } = graph;
  if (operation.action === 'create') {
    const node = buildMapTopic(operation.title, operation.at, '#1E96EB', true, operation);
    return { nodes: placeNewNodes([...nodes, node], edges, [node.id], operation.at), edges, id: node.id };
  }
  if (operation.action === 'add') {
    const parent = currentTopic(graph, operation.parent);
    return planChildTopic(nodes, edges, parent, operation.title, operation);
  }
  const { id } = operation;
  const node = currentTopic(graph, id);
  const topic = node.data.mindMap!;
  if (operation.action === 'arrange') return { nodes: layoutMindMap(nodes, edges, id, operation.layout), edges };
  if (operation.action === 'associate' || operation.action === 'reparent') {
    currentTopic(graph, operation.target);
    const plan = topicLinkTargets(nodes, edges, id, operation.action)(operation.target);
    if ('error' in plan) throw new Error('Invalid topic link: ' + plan.error);
    if (plan.action === 'reparent') return replaceTopicParent(nodes, edges, plan, branchWire);
    const edge: ThoughtEdge = {
      id: 'crosslink-' + generateId(), source: id, target: operation.target, type: 'smoothstep',
      style: { stroke: 'var(--color-ink-muted)', strokeDasharray: '2 5', strokeWidth: 2 },
      data: { isAssociation: true, createdAt: new Date().toISOString() },
    };
    return { nodes, edges: [...edges, edge] };
  }
  if (operation.action === 'rename') return { nodes: renamedTopics(nodes, edges, node, operation.title), edges };
  const mindMap = { ...topic };
  if (operation.action === 'fold') {
    if (!mindMapIndex(edges).children.has(id)) throw new Error('This topic has no branches to fold.');
    mindMap.folded = operation.folded;
  } else if (operation.action === 'mark') {
    if (operation.mark) mindMap.researchMark = operation.mark;
    else delete mindMap.researchMark;
  }
  const updated = { ...node, data: { ...node.data, mindMap } };
  return { nodes: nodes.map(item => item === node ? updated : item), edges };
}

/** Never hold a draft graph across an await. The live store owns numbering,
 * undo and persistence. An invalid operation discards the entire plan. */
export function applyTopicOperations(store: CanvasStore, canvasId: string, operations: TopicOperation[]) {
  const first = operations[0];
  if (!first) throw new Error('No topic operation.');
  const id = first.action === 'create' ? undefined : first.action === 'add' ? first.parent : first.id;
  requireEditableMap(store, canvasId, id);
  const state = store.getState();
  let graph: Graph = { nodes: state.nodes, edges: state.edges };
  const created: string[] = [];
  for (const operation of operations) {
    if (operation.action === 'lineage') {
      const ids = new Map<string, string>();
      for (const topic of operation.plan.topics) {
        const parent = topic.parent ? ids.get(topic.parent)! : operation.id;
        const result = apply(graph, { action: 'add', parent, title: topic.title, body: topic.body });
        const id = result.id!;
        ids.set(topic.key, id);
        created.push(id);
        graph = { nodes: result.nodes, edges: result.edges };
        if (topic.mark) graph = apply(graph, { action: 'mark', id, mark: topic.mark });
      }
      for (const link of operation.plan.associations) {
        graph = apply(graph, { action: 'associate', id: ids.get(link.source)!, target: ids.get(link.target)! });
      }
      continue;
    }
    const result = apply(graph, operation);
    if (result.id) created.push(result.id);
    graph = { nodes: result.nodes, edges: result.edges };
  }
  state.pushHistory();
  store.setState(graph);
  store.getState().pushHistory();
  return created;
}
