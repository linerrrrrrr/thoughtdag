import type { ThoughtData, ThoughtEdge, ThoughtNode } from '../types';
import { chapterReferenceHandle, isChapterRulerHandle } from './graph';
import { isOverviewRulerHandle, overviewChapterLevelFilter, overviewRulerMarks } from './overview-ruler';

interface RulerVisibilityPolicy {
  all: boolean;
  chapters: boolean;
  highlights: boolean;
  hiddenChapters: Set<string>;
}

export interface OverviewRulerVisibility {
  hiddenNodeIds: ReadonlySet<string>;
  hiddenEdgeIds: ReadonlySet<string>;
}

const empty: OverviewRulerVisibility = { hiddenNodeIds: new Set(), hiddenEdgeIds: new Set() };
const policies = new WeakMap<ThoughtData, RulerVisibilityPolicy | null>();

function policyFor(data: ThoughtData): RulerVisibilityPolicy | null {
  const previous = policies.get(data);
  if (previous !== undefined) return previous;
  const hiddenChapters = new Set<string>();
  for (const attachment of data.attachments ?? []) {
    for (const chapter of attachment.documentOutline?.chapters ?? []) {
      if (chapter.hidden) hiddenChapters.add(`ruler/chapter/${encodeURIComponent(attachment.id)}/attachment/${encodeURIComponent(chapter.id)}`);
    }
  }
  const levels = overviewChapterLevelFilter(data);
  const chapters = !!data.overviewChaptersHidden || levels?.size === 0;
  if (levels?.size && !data.overviewRulerHidden && !chapters) {
    // Resolve known depths through the same source index as the visible ruler.
    // Unresolved/stale handles have no reliable depth and remain untouched.
    for (const mark of overviewRulerMarks(data)) {
      if (mark.chapter && !levels.has(mark.chapter.depth)) hiddenChapters.add(mark.id);
    }
  }
  const policy = data.overviewRulerHidden || chapters || data.overviewHighlightsHidden || hiddenChapters.size
    ? { all: !!data.overviewRulerHidden, chapters,
      highlights: !!data.overviewHighlightsHidden, hiddenChapters } : null;
  policies.set(data, policy);
  return policy;
}

function explicitlyClosed(edge: ThoughtEdge, policy: RulerVisibilityPolicy): boolean {
  // Geometry may currently use a regular port, while the saved chapter handle
  // still owns the reference. A missing or stale mark alone never closes it.
  const handle = chapterReferenceHandle(edge) ?? edge.sourceHandle;
  if (!isOverviewRulerHandle(handle)) return false;
  return policy.all || (isChapterRulerHandle(handle)
    ? policy.chapters || policy.hiddenChapters.has(handle)
    : policy.highlights);
}

/** Keep outer fold controls reachable without making an inner folded node
 * immune to its parent's fold. Strongly connected controls share one root;
 * this conservative cycle boundary cannot swallow its own reopen button. */
function outerClosedSources(sources: Set<string>, closed: Set<string>, nodes: readonly ThoughtNode[],
  edges: readonly ThoughtEdge[], outgoing: ReadonlyMap<string, readonly ThoughtEdge[]>): Set<string> {
  if (sources.size <= 1) return sources;
  const ids = new Set(nodes.map(node => node.id));
  const visited = new Set<string>(), order: string[] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const stack: { id: string; exit: boolean }[] = [{ id: node.id, exit: false }];
    while (stack.length) {
      const item = stack.pop()!;
      if (item.exit) { order.push(item.id); continue; }
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      stack.push({ id: item.id, exit: true });
      for (const edge of outgoing.get(item.id) ?? []) {
        if (ids.has(edge.target) && !visited.has(edge.target)) stack.push({ id: edge.target, exit: false });
      }
    }
  }
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    const list = incoming.get(edge.target) ?? [];
    list.push(edge.source);
    incoming.set(edge.target, list);
  }
  const component = new Map<string, number>();
  let count = 0;
  for (let index = order.length - 1; index >= 0; index--) {
    const id = order[index];
    if (component.has(id)) continue;
    const stack = [id];
    component.set(id, count);
    while (stack.length) {
      for (const parent of incoming.get(stack.pop()!) ?? []) {
        if (component.has(parent)) continue;
        component.set(parent, count);
        stack.push(parent);
      }
    }
    count++;
  }
  const downstream = new Map<number, Set<number>>();
  for (const edge of edges) {
    const from = component.get(edge.source), to = component.get(edge.target);
    if (from === undefined || to === undefined || from === to) continue;
    const next = downstream.get(from) ?? new Set<number>();
    next.add(to);
    downstream.set(from, next);
  }
  const descendants = new Set<number>();
  const queue: number[] = [];
  for (const edge of edges) {
    if (!closed.has(edge.id)) continue;
    const from = component.get(edge.source), to = component.get(edge.target);
    if (from === undefined || to === undefined) continue;
    if (from !== to) queue.push(to);
    else queue.push(...downstream.get(from) ?? []);
  }
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (descendants.has(id)) continue;
    descendants.add(id);
    for (const next of downstream.get(id) ?? []) queue.push(next);
  }
  return new Set([...sources].filter(id => !descendants.has(component.get(id)!)));
}

/** Display-only folding of a ruler's attached branches.
 *
 * Start with the descendants of explicitly closed ruler edges. Any of these
 * nodes still reachable from a visible external source through open edges is
 * shared, and remains visible together with its continuation. Reachability,
 * rather than repeatedly checking indegrees, also handles cycles correctly.
 * Outer sources with a closed ruler remain available as controls; traversal
 * stops when a back edge reaches one. An inner source still folds with its
 * parent and keeps its own preference for the next reopen. Saved data is
 * never changed. With no explicit preference this is one cheap node pass.
 */
export function overviewRulerVisibility(
  nodes: readonly ThoughtNode[], edges: readonly ThoughtEdge[],
): OverviewRulerVisibility {
  const active = new Map<string, RulerVisibilityPolicy>();
  for (const node of nodes) {
    const policy = policyFor(node.data);
    if (policy) active.set(node.id, policy);
  }
  if (!active.size) return empty;
  const closed = new Set<string>(), sources = new Set<string>();
  const seeds: string[] = [];
  for (const edge of edges) {
    const policy = active.get(edge.source);
    if (!policy || !explicitlyClosed(edge, policy)) continue;
    closed.add(edge.id);
    sources.add(edge.source);
    seeds.push(edge.target);
  }
  if (!closed.size) return empty;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const outgoing = new Map<string, ThoughtEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  const protectedSources = outerClosedSources(sources, closed, nodes, edges, outgoing);

  const candidates = new Set<string>();
  const queue = [...seeds];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (!byId.has(id) || protectedSources.has(id) || candidates.has(id)) continue;
    candidates.add(id);
    for (const edge of outgoing.get(id) ?? []) queue.push(edge.target);
  }

  // Nodes outside this branch are independent canvas objects. An existing
  // hidden object or edge cannot serve as a visible alternative incoming path.
  const visible = new Set<string>();
  const reachable = nodes.filter(node => !node.hidden && (!candidates.has(node.id) || protectedSources.has(node.id))).map(node => node.id);
  for (let index = 0; index < reachable.length; index++) {
    const id = reachable[index];
    const node = byId.get(id);
    if (!node || node.hidden || visible.has(id)) continue;
    visible.add(id);
    for (const edge of outgoing.get(id) ?? []) {
      if (!edge.hidden && !closed.has(edge.id)) reachable.push(edge.target);
    }
  }
  const hiddenNodeIds = new Set([...candidates].filter(id => !visible.has(id)));
  const hiddenEdgeIds = new Set(closed);
  for (const edge of edges) {
    if (hiddenNodeIds.has(edge.source) || hiddenNodeIds.has(edge.target)) hiddenEdgeIds.add(edge.id);
  }
  return { hiddenNodeIds, hiddenEdgeIds };
}
