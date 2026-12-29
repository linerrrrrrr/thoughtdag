import type { Attachment, ThoughtNode, ThoughtEdge } from '../types';
import { attachmentContextKey } from './attachment-fingerprint';
import { permitsContextWire } from './mind-map-context';

export type EdgeRelation = 'continue' | 'reference' | 'association' | 'bidirectional';
type EdgeSemantics = Pick<ThoughtEdge, 'data' | 'sourceHandle'>;
const CONTENT_KINDS = new Set(['markdown', 'file', 'link']);

export function isChapterRulerHandle(value?: string | null): value is `ruler/chapter/${string}` {
  return typeof value === 'string' && /^ruler\/chapter\/[^/]*\/(?:question|response|attachment)\/[^/]+$/.test(value);
}

export function chapterReferenceHandle(edge: Pick<ThoughtEdge, 'data' | 'sourceHandle'>): string | undefined {
  const handle = edge.data?.chapterHandle ?? edge.sourceHandle;
  return isChapterRulerHandle(handle) ? handle : undefined;
}

export function isHighlightRulerHandle(id: string | null | undefined): id is string {
  return typeof id === 'string' && /^ruler\/(?:text\/[^/]*\/[^/]+\/\d+|mark\/[^/]+\/[^/]+)$/.test(id);
}

/** A heading is always scoped. A highlight wired to a material is an
 * excerpt, whereas a highlight on a conversation branch steers a question. */
export function referenceRangeHandle(edge: EdgeSemantics, target?: ThoughtNode): string | undefined {
  if (edge.data?.mindMap) return undefined;
  const saved = chapterReferenceHandle(edge) ?? edge.data?.highlightHandle;
  if (saved) return saved;
  if (CONTENT_KINDS.has(target?.data.stepKind ?? '') && isHighlightRulerHandle(edge.sourceHandle)) return edge.sourceHandle;
}

/** Legacy mind maps stored an association flag alongside the hierarchy. */
export function isBidirectionalEdge(edge: EdgeSemantics): boolean {
  return edge.data?.mindMap === true;
}

export function edgeRelation(edge: EdgeSemantics): EdgeRelation {
  if (isBidirectionalEdge(edge)) return 'bidirectional';
  if (edge.data?.isAssociation || edge.data?.isBidirectional) return 'association';
  return edge.data?.isCrossLink || referenceRangeHandle(edge) ? 'reference' : 'continue';
}

/** Only ordinary continuations own conversation layout, execution and deletion. */
export function isStructuralEdge(edge: EdgeSemantics): boolean {
  return edgeRelation(edge) === 'continue';
}

export function isFullContextEdge(edge: EdgeSemantics): boolean {
  const role = edgeRelation(edge);
  return role === 'continue' || role === 'bidirectional';
}

/** Only one-way wires define a direction for placement and copying. */
export function isDirectedContextEdge(edge: EdgeSemantics): boolean {
  const role = edgeRelation(edge);
  return role === 'continue' || role === 'reference';
}

export function carriesContext(edge: EdgeSemantics): boolean {
  return edgeRelation(edge) !== 'association';
}

/** The reverse view shares the wire id. Handles, selections and sort order
 * belong to their own endpoint. Never persist this projection. */
function reverseInput(edge: ThoughtEdge): ThoughtEdge {
  return {
    ...edge, source: edge.target, target: edge.source, sourceHandle: undefined, targetHandle: undefined,
    data: { ...edge.data, contextOrder: edge.data?.reverseContextOrder, reverseContextOrder: edge.data?.contextOrder,
      chapterHandle: undefined, highlightHandle: undefined, highlightPrompt: undefined },
  };
}

export function directedContextEdges(edges: ThoughtEdge[]): ThoughtEdge[] {
  const result: ThoughtEdge[] = [];
  for (const edge of edges) {
    if (!carriesContext(edge)) continue;
    result.push(edge);
    if (isBidirectionalEdge(edge) && edge.source !== edge.target) result.push(reverseInput(edge));
  }
  return result;
}

export function incomingContextEdges(nodeId: string, edges: ThoughtEdge[]): ThoughtEdge[] {
  const result: ThoughtEdge[] = [];
  for (const edge of edges) {
    if (edge.target === nodeId && carriesContext(edge)) result.push(edge);
    else if (edge.source === nodeId && isBidirectionalEdge(edge)) result.push(reverseInput(edge));
  }
  return result;
}

export function inheritedAttachments(nodeId: string, nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  const result: { attachment: Attachment; sourceNodeId: string; sourceQuestion: string; excludedByAncestor: boolean }[] = [];
  const seenFingerprints = new Set<string>();
  // References do not inherit attachments; list the same material and
  // conversation layers that the prompt compiler actually consumes.
  const { materials, mainline } = partitionContext(nodeId, nodes, edges);
  const ordered = [...materials, ...mainline];

  // Collect all ancestor exclusions (propagation)
  const ancestorExcludes = new Set<string>();
  for (const node of ordered) {
    if (node.id !== nodeId) {
      for (const exId of (node.data.excludedAttachmentIds || [])) {
        ancestorExcludes.add(exId);
      }
    }
  }

  // Collect attachments from ancestors (not self), with dedup
  for (const node of ordered) {
    if (node.id === nodeId || node.data.archived) continue;
    for (const att of (node.data.attachments || [])) {
      const fp = attachmentContextKey(att);
      if (seenFingerprints.has(fp)) continue;
      seenFingerprints.add(fp);
      result.push({
        attachment: att,
        sourceNodeId: node.id,
        sourceQuestion: node.data.question,
        excludedByAncestor: ancestorExcludes.has(att.id),
      });
    }
  }

  return result;
}

/** Post-order DFS through continuations and either end of a shared wire.
 * A reference supplies one node without reopening that node's inputs.
 * An explicit stack keeps deep topic trees and feedback paths bounded. */
export function walkUpAncestors(
  startIds: string | string[],
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
): { ordered: ThoughtNode[]; visitedEdgeIds: Set<string> } {
  return walkInputs(startIds, indexNodes(nodes), edges);
}

function indexNodes(nodes: ThoughtNode[]) {
  const byId = new Map<string, ThoughtNode>();
  for (const node of nodes) if (!byId.has(node.id)) byId.set(node.id, node);
  return byId;
}

function walkInputs(startIds: string | string[], byId: Map<string, ThoughtNode>, edges: ThoughtEdge[]) {
  const starts = Array.isArray(startIds) ? startIds : [startIds];
  const visitedEdgeIds = new Set<string>();
  const incomingByTarget = new Map<string, ThoughtEdge[]>();
  for (const edge of directedContextEdges(edges)) {
    if (!permitsContextWire(edge, byId)) continue;
    // A return path can never feed the current turn back into itself.
    if (starts.length === 1 && edge.source === starts[0]) continue;
    const incoming = incomingByTarget.get(edge.target) ?? [];
    incoming.push(edge);
    incomingByTarget.set(edge.target, incoming);
  }

  const references = new Set<ThoughtNode>();
  let reorder = false;
  function postOrder(roots: string[], structuralOnly: boolean) {
    const visited = new Set<string>();
    const ordered = new Set<ThoughtNode>();
    const pendingInputs = new Map<string, ThoughtEdge>();
    const stack: { node: ThoughtNode; incoming: ThoughtEdge[]; index: number }[] = [];
    function enter(node: ThoughtNode) {
      visited.add(node.id);
      const incoming = incomingByTarget.get(node.id) ?? [];
      if (!structuralOnly && incoming.length > 1) {
        // Stable sort preserves canvas order on ties. A two-way shortcut
        // between siblings must not pull a later input ahead of its turn.
        incoming.sort((a, b) =>
          (a.data?.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data?.contextOrder ?? Number.MAX_SAFE_INTEGER));
        for (const edge of incoming) {
          if (!visited.has(edge.source) && !pendingInputs.has(edge.source) && isFullContextEdge(edge)) {
            pendingInputs.set(edge.source, edge);
          }
        }
      }
      stack.push({ node, incoming, index: 0 });
    }
    for (const id of roots) {
      const root = byId.get(id);
      if (!root || visited.has(id)) continue;
      enter(root);
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const edge = frame.incoming[frame.index++];
        if (!edge) {
          ordered.add(frame.node);
          stack.pop();
          continue;
        }
        if (structuralOnly && !isStructuralEdge(edge)) continue;
        const source = byId.get(edge.source);
        if (!source) continue;
        visitedEdgeIds.add(edge.id);
        const pending = pendingInputs.get(source.id);
        if (pending && pending !== edge && isBidirectionalEdge(edge)) continue;
        if (referenceRangeHandle(edge, frame.node)) continue;
        if (isSingleNodeReference(edge)) references.add(source);
        else if (!visited.has(source.id)) enter(source);
        else if (!ordered.has(source) && isStructuralEdge(edge)) reorder = true;
      }
    }
    return ordered;
  }

  let ordered = postOrder(starts, false);
  // A shortcut through a peer can reach a successor before its parent.
  // Keep the discovered priority, but settle directional dependencies first.
  if (reorder) ordered = postOrder(Array.from(ordered, node => node.id), true);
  const leaves = [...references].filter(node => !ordered.has(node));
  return { ordered: [...leaves, ...ordered], visitedEdgeIds };
}

/** A conversation starts wherever the current graph has no structural input. */
export function isConversationStart(nodeId: string, edges: ThoughtEdge[]): boolean {
  return !edges.some((edge) => edge.target === nodeId && isStructuralEdge(edge));
}

/** Native session provenance preserves a conversation's axis without assigning node kinds. */
function conversationSession(node: ThoughtNode | undefined): string | undefined {
  const own = node?.data.agentSession;
  if (own?.sessionId) return `${own.runtime}:${own.sessionId}`;
  const imported = node?.data.importSource;
  if (!imported) return undefined;
  const delegated = imported.subagent ? `:${imported.subagent.of}:${imported.itemIds[0] ?? ''}` : '';
  return `${imported.runner}:${imported.sessionId}${delegated}`;
}

/** Stable layout ownership: native conversation continuity, creation time, then ids. */
export function orderConversationEdges(nodes: ThoughtNode[], edges: ThoughtEdge[]): ThoughtEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const continuesSession = (edge: ThoughtEdge) => {
    const source = conversationSession(byId.get(edge.source));
    return !!source && source === conversationSession(byId.get(edge.target));
  };
  const createdAt = (edge: ThoughtEdge) => edge.data?.createdAt ?? byId.get(edge.target)?.data.createdAt ?? '';
  return [...edges].sort((a, b) => Number(continuesSession(b)) - Number(continuesSession(a))
    || createdAt(a).localeCompare(createdAt(b)) || a.source.localeCompare(b.source)
    || a.target.localeCompare(b.target) || a.id.localeCompare(b.id));
}

/** References carry exactly one turn. */
export function isSingleNodeReference(edge: ThoughtEdge): boolean {
  return edgeRelation(edge) === 'reference';
}

/** One dashed reference feeding a context. */
export interface ContextReference {
  source: ThoughtNode;
  edge: ThoughtEdge;
  /** A missing or disabled range never falls back to the whole source. */
  rangeHandle?: string;
  /** Shared by readers of this partition without a separate send request. */
  rangeAttachments?: { excluded: ReadonlySet<string>; included: ReadonlySet<string> };
}

export interface ContextPartition {
  /** Full-context routes, including bidirectional and archived bridges. */
  structural: { ordered: ThoughtNode[]; visitedEdgeIds: Set<string> };
  /** Content nodes (Markdown / files / links) feeding this context. */
  materials: ThoughtNode[];
  /** Cross-links that supply material nodes, in the same order as intake. */
  materialReferences: ContextReference[];
  /** Dashed cross-links into the mainline, one reference block each. */
  references: ContextReference[];
  /** Full turns in chain order, the node itself last. */
  mainline: ThoughtNode[];
}

/**
 * The layered view of a node's context — the single structure behind the
 * prompt builder, the panel's context tree and the follow-up preview, so
 * what the model reads and what the user sees never drift apart.
 *
 * Layers by HOW content enters (the One Rule, ordered):
 *   materials  — content nodes: background blocks with [Markdown]/[File] identity
 *   references — dashed edges: fenced [Reference] blocks of one turn
 *   mainline   — continuations and shared turns, respecting chain order
 * A reference never forwards its own references (one level of indirection).
 */
export function partitionContext(
  nodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
): ContextPartition {
  const byId = indexNodes(nodes);
  const full: ThoughtEdge[] = [];
  const crossLinks: ThoughtEdge[] = [];
  for (const edge of edges) {
    if (!carriesContext(edge) || !permitsContextWire(edge, byId)) continue;
    if (isSingleNodeReference(edge) || referenceRangeHandle(edge, byId.get(edge.target))) crossLinks.push(edge);
    else full.push(edge);
  }

  const ancestry = walkInputs(nodeId, byId, full);
  const structuralOrdered = ancestry.ordered;
  const materials: ThoughtNode[] = [];
  const mainline: ThoughtNode[] = [];
  for (const n of structuralOrdered) {
    (CONTENT_KINDS.has(n.data.stepKind ?? '') ? materials : mainline).push(n);
  }
  const mainlineIds = new Set(structuralOrdered.map((n) => n.id));

  // References: cross-links pointing at the node or any structural ancestor
  const references: ContextReference[] = [];
  const materialReferences: ContextReference[] = [];
  const seenRefSources = new Set<string>();
  const seenRanges = new Set<string>();
  for (const edge of crossLinks) {
    if (!mainlineIds.has(edge.target) || edge.source === nodeId) continue;
    const source = byId.get(edge.source);
    if (!source) continue;
    const rangeHandle = referenceRangeHandle(edge, byId.get(edge.target));
    if (rangeHandle) {
      const key = JSON.stringify([source.id, rangeHandle]);
      if (!seenRanges.has(key)) references.push({ source, edge, rangeHandle });
      seenRanges.add(key);
      continue;
    }
    if (mainlineIds.has(edge.source) || seenRefSources.has(edge.source)) continue;
    seenRefSources.add(edge.source);
    if (CONTENT_KINDS.has(source.data.stepKind ?? '')) {
      // Hand-wired material is still material — full identity block, no trail
      materials.push(source);
      materialReferences.push({ source, edge });
      continue;
    }
    references.push({ source, edge });
  }

  // Exports, summaries and context focus read excerpts independently of the
  // prompt compiler. Carry the destination's attachment choices with them.
  if (seenRanges.size) {
    const excluded = new Set([...materials, ...mainline].flatMap(n => n.data.excludedAttachmentIds ?? []));
    const included = new Set(byId.get(nodeId)?.data.includedAttachmentIds);
    if (excluded.size || included.size) {
      const rangeAttachments = { excluded, included };
      for (const ref of references) if (ref.rangeHandle) ref.rangeAttachments = rangeAttachments;
    }
  }

  return { structural: ancestry, materials, materialReferences, references, mainline };
}

/** Nodes that actually enter context: materials, single-turn references, then the conversation. */
export function getContextPath(
  nodeId: string,
  nodes: ThoughtNode[],
  edges: ThoughtEdge[],
  { wholeNodesOnly = false } = {},
): ThoughtNode[] {
  const { materials, references, mainline } = partitionContext(nodeId, nodes, edges);
  const seen = new Set<string>();
  const sources = wholeNodesOnly ? references.filter(ref => !ref.rangeHandle) : references;
  return [...materials, ...sources.map(ref => ref.source), ...mainline].filter((node) => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    return true;
  });
}

/**
 * Transitive reduction of a selection: keep only the nodes with NO selected
 * STRUCTURAL descendant (the maximal antichain / the sinks of each selected
 * cluster). Wiring the sinks alone feeds the complete context — every
 * selected ancestor flows in along its chain — with zero redundant
 * "residual" edges. Reachability deliberately ignores dashed references:
 * they carry quotes, not full content, so they must not justify dropping a
 * solid edge.
 */
export function selectionSinks(nodeIds: string[], edges: ThoughtEdge[]): string[] {
  const selected = new Set(nodeIds);
  return nodeIds.filter((id) => !getDescendantIds(id, edges).some((d) => selected.has(d)));
}

/** Follow conversation edges only. Any downstream node still receiving context
 * from outside the branch keeps its own downstream path, even across merges. */
export function branchDeletionScope(rootId: string, nodes: ThoughtNode[], edges: ThoughtEdge[]) {
  const eligible = new Set(nodes.filter(node => node.data.stepKind !== 'frame').map(node => node.id));
  const ids = new Set<string>();
  if (!eligible.has(rootId)) return { ids, retained: 0 };

  const outgoing = new Map<string, ThoughtEdge[]>();
  for (const edge of directedContextEdges(edges)) {
    if (!eligible.has(edge.source) || !eligible.has(edge.target)) continue;
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  // Both sets are iterative work lists. A diamond is visited once per pass.
  ids.add(rootId);
  for (const id of ids) {
    for (const edge of outgoing.get(id) ?? []) if (isStructuralEdge(edge)) ids.add(edge.target);
  }

  // A material receives context without becoming part of the upstream
  // conversation's lifetime. Keep it and its downstream paths unless the
  // user explicitly chose that material as the deletion root.
  const keep = new Set(nodes.filter(n => n.id !== rootId && ids.has(n.id) && CONTENT_KINDS.has(n.data.stepKind ?? ''))
    .map(n => n.id));
  // External references also supply context, but never expand the deletion.
  for (const [source, links] of outgoing) {
    if (ids.has(source)) continue;
    for (const { target } of links) if (target !== rootId && ids.has(target)) keep.add(target);
  }
  for (const id of keep) {
    for (const { target } of outgoing.get(id) ?? []) if (target !== rootId && ids.has(target)) keep.add(target);
  }
  for (const id of keep) ids.delete(id);
  return { ids, retained: keep.size };
}

// All structural descendants (cross-links don't count as parent-child).
export function getDescendantIds(
  nodeId: string,
  edges: ThoughtEdge[]
): string[] {
  const descendants: string[] = [];
  const queue = [nodeId];
  const visited = new Set(queue);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = edges.filter((e) => e.source === current && isStructuralEdge(e))
      .map((e) => e.target).filter((id) => !visited.has(id));
    for (const id of children) visited.add(id);
    descendants.push(...children);
    queue.push(...children);
  }
  return descendants;
}
