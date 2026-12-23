import type { HighlightPrompt, ThoughtEdge, ThoughtNode } from '../types';
import { isHighlightPromptText } from './highlight-prompt-text';
import { rulerSourceHandle } from './edge-anchors';
import { chapterReferenceHandle, edgeRelation, isStructuralEdge, type EdgeRelation } from './graph';

export interface EdgeEditSettings {
  relation: EdgeRelation;
  route: 'inherit' | 'auto' | 'curve' | 'orthogonal';
  label: string;
  highlightPrompt?: HighlightPrompt;
}

export type EdgeSettingsPatch = Partial<EdgeEditSettings> | ((edge: ThoughtEdge) => Partial<EdgeEditSettings>);

export type EdgeEditError = 'missing-node' | 'self-loop' | 'cycle' | 'restricted' | 'invalid-settings';
export type EdgeEditRestriction = 'material' | 'frame';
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

/** Materials and regions retain their existing connection constraints. */
export function edgeEditRestriction(edge: ThoughtEdge, nodes: ThoughtNode[]): EdgeEditRestriction | null {
  const endpoints = nodes.filter((node) => node.id === edge.source || node.id === edge.target);
  if (endpoints.some((node) => node.data.stepKind === 'frame')) return 'frame';
  if (endpoints.some((node) => ['markdown', 'file', 'link'].includes(node.data.stepKind ?? ''))) return 'material';
  return null;
}

export function canSetEdgeRelation(edge: ThoughtEdge, restriction: EdgeEditRestriction | null, relation: EdgeRelation): boolean {
  if (edge.data?.mindMap === true) return relation === 'association';
  if (restriction === 'frame') return edgeRelation(edge) === relation;
  // A material can opt out and restore its original intake route.
  if (restriction === 'material') return relation === 'association' || relation === (edge.data?.isCrossLink ? 'reference' : 'continue');
  return true;
}

/** Validate a draft without changing nodes, history, or the supplied edge. */
export function applyEdgeSettings(
  edge: ThoughtEdge, nodes: ThoughtNode[], edges: ThoughtEdge[], settings: EdgeEditSettings,
): EdgeEditResult {
  if (!nodes.some((node) => node.id === edge.source) || !nodes.some((node) => node.id === edge.target)) {
    return { ok: false, error: 'missing-node' };
  }
  if (!['continue', 'reference', 'association'].includes(settings.relation)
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

  // Reference cycles are an existing feedback mechanism. A new structural
  // connection must preserve the DAG, including cycles longer than one hop.
  if (relationChanged && settings.relation === 'continue') {
    if (edge.source === edge.target) return { ok: false, error: 'self-loop' };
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
    if (settings.relation === 'continue') {
      delete data.isCrossLink;
      delete data.chapterHandle;
      result = {
        ...result, sourceHandle: chapterReferenceHandle(edge) ? 'continue' : rulerSourceHandle(edge.sourceHandle) ?? 'continue', targetHandle: 'top', animated: false,
        style: { ...edge.style, strokeDasharray: undefined },
      };
    } else if (settings.relation === 'reference') {
      data.isCrossLink = true;
      result = { ...result, animated: false, style: { ...edge.style, strokeDasharray: '8 4' } };
    } else {
      if (restricted !== 'material') delete data.isCrossLink;
      data.isAssociation = true;
      result = { ...result, animated: false, style: { ...edge.style, strokeDasharray: '2 5' } };
    }
  }
  return { ok: true, edge: result, semanticChanged: relationChanged || data.highlightPrompt !== edge.data?.highlightPrompt };
}
