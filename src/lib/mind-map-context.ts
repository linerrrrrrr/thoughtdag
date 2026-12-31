import type { ThoughtEdge, ThoughtNode } from '../types';
import { mindMapIndex } from './mind-map-layout';

/** Both API conversations and agents have no stepKind. Ports are only geometry. */
export function mindMapLinkRule(source?: ThoughtNode, target?: ThoughtNode) {
  if (source?.data.stepKind === 'folder' || target?.data.stepKind === 'folder') return 'blocked';
  const a = source?.data.mindMap, b = target?.data.mindMap;
  if (!a && !b) return 'ordinary';
  if (!source?.data.stepKind || !target?.data.stepKind || source.data.stepKind === 'frame'
    || target.data.stepKind === 'frame' || source.id === target.id) return 'blocked';
  return a && b ? 'topics' : 'association';
}

/** Guard raw snapshots as well as the normalized store. In particular, a
 * forged hierarchy flag must never turn a conversation into a map topic. */
export function permitsContextWire(edge: ThoughtEdge, byId: ReadonlyMap<string, ThoughtNode>) {
  const rule = mindMapLinkRule(byId.get(edge.source), byId.get(edge.target));
  return rule === 'ordinary' ? !edge.data?.mindMap : rule === 'topics' && !!edge.data?.mindMap;
}

// Keep saved branch appearance and input ordering. A topic-to-topic line
// outside the tree is visual only, even if an import carries extra flags.
const topicEdgeFields = new Set(['mindMap', 'isBidirectional', 'isAssociation', 'route', 'label',
  'contextOrder', 'reverseContextOrder', 'createdAt', 'focusRole']);

/** Reconcile old and imported wires against the actual endpoints. Never
 * promote an old partial connection to consent to share the entire graph. */
export function normalizeMindMapLinks(nodes: ThoughtNode[], edges: ThoughtEdge[]): ThoughtEdge[] {
  if (!edges.length) return edges;
  if (!nodes.some(n => n.data.mindMap || n.data.stepKind === 'folder') && !edges.some(e => e.data?.mindMap || e.data?.isBidirectional)) return edges;
  const byId = new Map(nodes.map(n => [n.id, n]));
  // Each component has a single unowned root. Compress paths so checking
  // the last edge of a deep imported tree does not retrace every branch.
  const owners = new Map<string, string>();
  const rootOf = (id: string) => {
    while (owners.has(id)) {
      const parent = owners.get(id)!;
      const next = owners.get(parent) ?? parent;
      owners.set(id, next);
      id = next;
    }
    return id;
  };
  let result: ThoughtEdge[] | undefined;
  for (const [i, edge] of edges.entries()) {
    const rule = mindMapLinkRule(byId.get(edge.source), byId.get(edge.target));
    let data = edge.data;
    let next: ThoughtEdge | undefined = edge;
    if (rule === 'topics' && data && Object.keys(data).some(key => !topicEdgeFields.has(key))) {
      data = Object.fromEntries(Object.entries(data).filter(([key]) => topicEdgeFields.has(key)));
      next = { ...edge, data };
    }
    if (rule === 'blocked' || (data?.mindMap && rule !== 'topics')) {
      next = undefined;
    } else if (data?.mindMap) {
      // Each topic has one parent at most. Reject loops and duplicate parents.
      const owner = rootOf(edge.source);
      if (owner === edge.target || owners.has(edge.target)) next = undefined;
      else {
        owners.set(edge.target, owner);
        if (!data.isBidirectional || data.isAssociation) {
          const clean = { ...data, isBidirectional: true };
          delete clean.isAssociation;
          next = { ...edge, data: clean };
        }
      }
    } else if (rule !== 'ordinary' || data?.isBidirectional) {
      if (!data?.isAssociation || data.isBidirectional || data.isCrossLink) {
        const clean = { ...data, isAssociation: true };
        delete clean.isCrossLink;
        delete clean.isBidirectional;
        delete clean.reverseContextOrder;
        next = { ...edge, data: clean, animated: false };
      }
    }
    if (next !== edge) result ??= edges.slice(0, i);
    if (next) result?.push(next);
  }
  return result ?? edges;
}

/** A child ID must never implicitly expand to the entire mind map. */
export function isMindMapAnchor(node: ThoughtNode, edges: readonly ThoughtEdge[]) {
  return !!node.data.mindMap && node.data.stepKind === 'markdown' && !node.data.archived
    && !mindMapIndex(edges).parent.has(node.id);
}

/** Read current membership at execution time, independent of folding, positions
 * and canvas visibility. Use local IDs so equal titles remain distinguishable. */
export function mindMapReferenceBlocks(ids: readonly string[] | undefined, nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  const blocks: { id: string; content: string }[] = [];
  if (!Array.isArray(ids) || !ids.length) return blocks;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const { children } = mindMapIndex(edges);
  for (const id of new Set(ids)) {
    const root = byId.get(id);
    if (!root || !isMindMapAnchor(root, edges)) continue;
    const members = new Map([[id, 1]]);
    const topics = [];
    for (const [key, localId] of members) {
      const node = byId.get(key)!;
      topics.push({ id: localId, title: node.data.question });
      for (const childId of children.get(key) ?? []) {
        const child = byId.get(childId);
        if (!child?.data.mindMap || child.data.stepKind !== 'markdown' || members.has(childId) || child.data.archived) continue;
        members.set(childId, members.size + 1);
      }
    }
    const relations = [];
    for (const e of edges) {
      const from = members.get(e.source), to = members.get(e.target);
      if (!from || !to || !e.data?.mindMap) continue;
      relations.push({ from, to, branch: true, label: e.data.label || undefined });
    }
    const number = root.data.nodeNumber ? ' #' + root.data.nodeNumber : '';
    const body = JSON.stringify({ kind: 'mindmap', root: 1, topics, relations });
    blocks.push({ id, content: '[Canvas graph' + number + ']\n' + body + '\n[/Canvas graph]' });
  }
  return blocks;
}
