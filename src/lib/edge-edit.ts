import type { HighlightPrompt, ThoughtEdge, ThoughtNode } from '../types';
import { isHighlightPromptText } from './highlight-prompt-text';
import { rulerSourceHandle } from './edge-anchors';
import { chapterReferenceHandle, edgeRelation, isStructuralEdge, referenceRangeHandle, type EdgeRelation } from './graph';
import { isHighlightRulerHandle } from './overview-ruler';

export const EDGE_RELATIONS = ['association', 'reference', 'continue', 'bidirectional'] as const satisfies readonly EdgeRelation[];

export interface EdgeEditSettings {
  relation: EdgeRelation;
  route: 'inherit' | 'auto' | 'curve' | 'orthogonal';
  label: string;
  highlightPrompt?: HighlightPrompt;
}

export type EdgeSettingsPatch = Partial<EdgeEditSettings> | ((edge: ThoughtEdge) => Partial<EdgeEditSettings>);

export type EdgeEditError = 'missing-node' | 'self-loop' | 'cycle' | 'duplicate' | 'restricted' | 'invalid-settings';
export type EdgeEditRestriction = 'mindMap' | 'chapter' | 'excerpt' | 'highlight' | 'frame';
export type EdgeEditResult = { ok: true; edge: ThoughtEdge; semanticChanged: boolean }
  | { ok: false; error: EdgeEditError };

export function readEdgeSettings(edge: ThoughtEdge): EdgeEditSettings {
  return {
    relation: edgeRelation(edge),
    route: edge.data?.route ?? 'inherit',
    label: edge.data?.label ?? '',
    ...(edge.data?.highlightPrompt && { highlightPrompt: edge.data.highlightPrompt }),
  };
}

/** Validate against the evolving graph, then commit all selected edges together.
 * A cycle formed only by multiple conversions must still reject the entire edit. */
export function applyBatchEdgeSettings(nodes: ThoughtNode[], edges: ThoughtEdge[], ids: string[], patch: EdgeSettingsPatch):
  { ok: true; edges: ThoughtEdge[] } | { ok: false; error: EdgeEditError } {
  const selected = new Set(ids);
  if (!selected.size || ids.some(id => !edges.some(edge => edge.id === id))) return { ok: false, error: 'missing-node' };
  let next = edges;
  for (const edge of edges) {
    if (!selected.has(edge.id)) continue;
    const changes = typeof patch === 'function' ? patch(edge) : patch;
    const result = applyEdgeSettings(edge, nodes, next, { ...readEdgeSettings(edge), ...changes });
    if (!result.ok) return result;
    if (JSON.stringify(result.edge) !== JSON.stringify(edge)) next = next.map(item => item.id === edge.id ? result.edge : item);
  }
  return { ok: true, edges: next };
}

/** Only the hierarchy, frames, and range-specific links constrain the purpose. */
export function edgeEditRestriction(edge: ThoughtEdge, nodes: ThoughtNode[]): EdgeEditRestriction | null {
  if (edge.data?.mindMap === true) return 'mindMap';
  if (nodes.some(node => (node.id === edge.source || node.id === edge.target) && node.data.stepKind === 'frame')) return 'frame';
  if (chapterReferenceHandle(edge)) return 'chapter';
  if (edge.data?.highlightHandle || isHighlightRulerHandle(edge.sourceHandle)) {
    return referenceRangeHandle(edge, nodes.find(node => node.id === edge.target)) ? 'excerpt' : 'highlight';
  }
  return null;
}

export function canSetEdgeRelation(edge: ThoughtEdge, restriction: EdgeEditRestriction | null, relation: EdgeRelation): boolean {
  if (restriction === 'mindMap' || restriction === 'frame') return edgeRelation(edge) === relation;
  if (restriction === 'chapter' || restriction === 'excerpt') return relation === 'association' || relation === 'reference';
  if (restriction === 'highlight') return relation !== 'bidirectional';
  return true;
}

/** Validate a draft without changing nodes, history, or the supplied edge. */
export function applyEdgeSettings(
  edge: ThoughtEdge, nodes: ThoughtNode[], edges: ThoughtEdge[], settings: EdgeEditSettings,
): EdgeEditResult {
  if (!nodes.some((node) => node.id === edge.source) || !nodes.some((node) => node.id === edge.target)) {
    return { ok: false, error: 'missing-node' };
  }
  if (!EDGE_RELATIONS.includes(settings.relation)
    || !['inherit', 'auto', 'curve', 'orthogonal'].includes(settings.route)
    || typeof settings.label !== 'string' || settings.label.length > 120
    || (settings.highlightPrompt !== undefined && typeof settings.highlightPrompt !== 'string'
      && !isHighlightPromptText(settings.highlightPrompt))) {
    return { ok: false, error: 'invalid-settings' };
  }
  const current = readEdgeSettings(edge);
  const relationChanged = current.relation !== settings.relation;
  const restricted = edgeEditRestriction(edge, nodes);
  if (!canSetEdgeRelation(edge, restricted, settings.relation)) return { ok: false, error: 'restricted' };

  if (relationChanged && edge.source === edge.target && (settings.relation === 'continue' || settings.relation === 'bidirectional')) {
    return { ok: false, error: 'self-loop' };
  }
  // A two-way input occupies both directions. Keep separate chapter and
  // highlight connections, which have their own range and instructions.
  if (relationChanged && !restricted && settings.relation !== 'association') {
    const conflict = edges.some(other => {
      if (other.id === edge.id || !((other.source === edge.source && other.target === edge.target)
        || (other.source === edge.target && other.target === edge.source))) return false;
      if (referenceRangeHandle(other) || isHighlightRulerHandle(other.sourceHandle)) return false;
      const role = edgeRelation(other);
      return role === 'bidirectional' || (settings.relation === 'bidirectional' && role !== 'association');
    });
    if (conflict) return { ok: false, error: 'duplicate' };
  }
  // Only a continuation adds a structural dependency to the DAG.
  if (relationChanged && settings.relation === 'continue') {
    const outgoing = new Map<string, string[]>();
    for (const candidate of edges) {
      if (candidate.id === edge.id || !isStructuralEdge(candidate)) continue;
      const targets = outgoing.get(candidate.source) ?? [];
      targets.push(candidate.target);
      outgoing.set(candidate.source, targets);
    }
    const pending = [edge.target], visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (id === edge.source) return { ok: false, error: 'cycle' };
      if (visited.has(id)) continue;
      visited.add(id);
      pending.push(...(outgoing.get(id) ?? []));
    }
  }

  const data = { ...edge.data };
  if (restricted === 'excerpt' && !data.highlightHandle) data.highlightHandle = edge.sourceHandle ?? undefined;
  if (settings.route === 'inherit') delete data.route;
  else data.route = settings.route;
  const label = settings.label.replace(/\s+/g, ' ').trim();
  if (label) data.label = label;
  else delete data.label;
  if (settings.highlightPrompt !== undefined) {
    const prompt = typeof settings.highlightPrompt === 'string' ? settings.highlightPrompt.trim() : settings.highlightPrompt;
    if (prompt) data.highlightPrompt = prompt;
    else delete data.highlightPrompt;
  }

  // Geometry and labels do not change the connection's context behavior.
  let result: ThoughtEdge = { ...edge, data };
  if (relationChanged) {
    delete data.isAssociation;
    delete data.isCrossLink;
    delete data.isBidirectional;
    delete data.reverseContextOrder;
    if (settings.relation === 'bidirectional') data.isBidirectional = true;
    if (settings.relation === 'association') data.isAssociation = true;
    if (settings.relation === 'reference') data.isCrossLink = true;
    const strokeDasharray = settings.relation === 'association' ? '2 5' : settings.relation === 'reference' ? '8 4' : undefined;
    result = { ...result, animated: false, style: { ...edge.style, strokeDasharray } };
    if (settings.relation === 'continue') {
      delete data.chapterHandle;
      result = { ...result, sourceHandle: rulerSourceHandle(edge.sourceHandle) ?? 'continue', targetHandle: 'top' };
    }
  }
  return { ok: true, edge: result, semanticChanged: relationChanged || data.highlightPrompt !== edge.data?.highlightPrompt };
}
