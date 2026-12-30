import type { ThoughtEdge, ThoughtNode } from '../types';
import { placeNewNodes } from './layout';

export interface SideTurn {
  edge: ThoughtEdge;
  node: ThoughtNode;
}

export interface SideBranch {
  id: string;
  /** Actual source turn, including a turn inside another side conversation. */
  owner: string;
  /** Visible canvas ancestor carrying the window and its switches. */
  surface: string;
  parent?: string;
  depth: number;
  edge: ThoughtEdge;
  turns: SideTurn[];
}

export function isSideDraft({ data }: ThoughtNode) {
  return !data.isLoading && !data.askedAt && !data.question && !data.response && !data.responses?.length;
}

/** Visibility alone is not ownership: queue reservations and folded nodes
 * are also hidden. Only explicit side-chat edges form a thread. */
export function sideGraph(nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const next = new Map<string, ThoughtEdge>();
  for (const edge of edges) if (edge.data?.sideDock === 'turn') next.set(edge.source, edge);

  function chain(first: ThoughtEdge): SideTurn[] {
    const turns: SideTurn[] = [];
    const seen = new Set([first.source]);
    let edge: ThoughtEdge | undefined = first;
    while (edge && !seen.has(edge.target)) {
      const node = byId.get(edge.target);
      if (!node || !!node.hidden !== !!byId.get(first.target)?.hidden) break;
      seen.add(node.id);
      turns.push({ edge, node });
      edge = next.get(node.id);
    }
    return turns;
  }

  const branches: SideBranch[] = [];
  const containing = new Map<string, SideBranch>();
  for (const edge of edges) {
    if (edge.data?.sideDock !== 'root' || !edge.hidden || !byId.get(edge.target)?.hidden || !byId.has(edge.source)) continue;
    const turns = chain(edge);
    if (!turns.length) continue;
    const branch = { id: edge.target, owner: edge.source, edge, turns, surface: edge.source, depth: 0 };
    branches.push(branch);
    for (const turn of turns) containing.set(turn.node.id, branch);
  }
  for (const branch of branches) {
    const seen = new Set([branch.id]);
    let parent = containing.get(branch.owner);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      branch.parent ??= parent.id;
      branch.surface = parent.owner;
      branch.depth++;
      parent = containing.get(parent.owner);
    }
  }
  return { byId, branches, containing, chain };
}

/** The edge visibility flag tracks the target's dock state. A hidden parent
 * still suppresses the rendered line until it also returns to the canvas. */
export function revealSideTurns(nodes: ThoughtNode[], edges: ThoughtEdge[], ids: string[], origin?: ThoughtNode['position']) {
  const family = new Set(ids);
  const shown = nodes.map((node): ThoughtNode => {
    if (!family.has(node.id)) return node;
    const editing = isSideDraft(node);
    return { ...node, hidden: false,
      data: { ...node.data, sideChatMember: undefined, isEditing: editing, questionEditor: editing ? 'canvas' : undefined } };
  });
  const links = edges.map(edge =>
    edge.data?.sideDock && edge.hidden && family.has(edge.target) ? { ...edge, hidden: false } : edge);
  return { nodes: placeNewNodes(shown, links, ids, origin), edges: links };
}

/** Ordinary delete only removes reviewed objects. A surviving conversation
 * whose only dock connection was cut must remain reachable on the canvas. */
export function removeGraphItems({ nodes, edges }: { nodes: ThoughtNode[]; edges: ThoughtEdge[] }, removed: Set<string>, cut: Set<string>) {
  const kept = removed.size ? nodes.filter(node => !removed.has(node.id)) : nodes;
  const links = edges.filter(edge => !cut.has(edge.id) && !removed.has(edge.source) && !removed.has(edge.target));
  const broken = edges.filter(edge => edge.hidden && edge.data?.sideDock && !removed.has(edge.target)
    && (removed.has(edge.source) || cut.has(edge.id)));
  if (!broken.length) return { nodes: kept, edges: links };
  const { chain, byId } = sideGraph(nodes, edges);
  const released = new Set<string>();
  for (const edge of broken) {
    if (!byId.get(edge.target)?.hidden) continue;
    const origin = edge.data?.sideOrigin;
    // Deleting the card returns the intact discussion to its living source.
    if (removed.has(edge.source) && edge.data?.sideDiscussionRoot && origin?.ownerId
      && byId.has(origin.ownerId) && !removed.has(origin.ownerId)) {
      links.push({ ...edge, source: origin.ownerId, sourceHandle: origin.handle ?? 'continue',
        data: { sideDock: 'root', sidePlain: origin.plain || !origin.handle, sideOrigin: origin } });
      continue;
    }
    for (const turn of chain(edge)) {
      if (removed.has(turn.node.id)) break;
      released.add(turn.node.id);
    }
  }
  return released.size ? revealSideTurns(kept, links, [...released], byId.get(broken[0].source)?.position)
    : { nodes: kept, edges: links };
}
