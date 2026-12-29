import type { ThoughtEdge, ThoughtNode } from '../types';
import { mindMapLinkRule } from './mind-map-context';
import { mindMapBranchIds, mindMapIndex } from './mind-map-layout';

export type TopicLinkAction = 'associate' | 'reparent';
export type InvalidTopicLink = 'blocked' | 'blockedChat' | 'blockedFrame' | 'selfParent' | 'selfLink'
  | 'duplicate' | 'duplicateParent' | 'alreadyFamily' | 'childCycle' | 'removeFirst' | 'chooseTopic';
export type TopicLinkResult =
  | { error: InvalidTopicLink }
  | { action: 'associate'; source: ThoughtNode; target: ThoughtNode }
  | { action: 'reparent'; source: ThoughtNode; target: ThoughtNode; previous?: ThoughtEdge };

function available(node?: ThoughtNode): node is ThoughtNode {
  return !!node && !node.hidden && node.connectable !== false && node.selectable !== false;
}

/** Compile one graph snapshot for hover. Always revalidate on release. */
export function topicLinkTargets(nodes: readonly ThoughtNode[], edges: readonly ThoughtEdge[], id: string, action: TopicLinkAction) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const source = byId.get(id);
  const { parent } = mindMapIndex(edges);
  const previous = edges.find(edge => edge.data?.mindMap && edge.target === id);
  const descendants = action === 'reparent' ? mindMapBranchIds(edges, id) : undefined;
  const adjacent = new Set<string>();
  for (const edge of edges) {
    if (edge.source === id) adjacent.add(edge.target);
    if (edge.target === id) adjacent.add(edge.source);
  }
  return (key: string): TopicLinkResult => {
    if (key === id) return { error: action === 'reparent' ? 'selfParent' : 'selfLink' };
    const target = byId.get(key);
    if (!available(source) || !source.data.mindMap || !available(target)) return { error: 'blocked' };
    const rule = mindMapLinkRule(source, target);
    if (rule === 'blocked') return { error: target.data.stepKind === 'frame' ? 'blockedFrame' : 'blockedChat' };
    if (action === 'reparent') {
      if (rule !== 'topics') return { error: 'chooseTopic' };
      if (previous?.source === key) return { error: 'duplicateParent' };
      if (descendants!.has(key)) return { error: 'childCycle' };
      if (adjacent.has(key)) return { error: 'removeFirst' };
      return { action, source, target, previous };
    }
    if (adjacent.has(key)) {
      return { error: parent.get(id) === key || parent.get(key) === id ? 'alreadyFamily' : 'duplicate' };
    }
    return { action, source, target };
  };
}

/** Keep the existing branch identity, order, style, label and route. Geometry
 * is recomputed by the router. No saved port can describe the new parent. */
export function replaceTopicParent(nodes: ThoughtNode[], edges: ThoughtEdge[],
  plan: Extract<TopicLinkResult, { action: 'reparent' }>, createEdge: (source: string, target: string, color: string) => ThoughtEdge) {
  const { source, target, previous } = plan;
  const branch = previous ? { ...previous, source: target.id, sourceHandle: null, targetHandle: null }
    : createEdge(target.id, source.id, source.data.mindMap!.color);
  return {
    nodes: target.data.mindMap?.folded ? nodes.map(n => n === target
      ? { ...n, data: { ...n.data, mindMap: { ...n.data.mindMap!, folded: false } } } : n) : nodes,
    edges: previous ? edges.map(e => e === previous ? branch : e) : [...edges, branch],
    branch,
  };
}
