import type { ThoughtEdge, ThoughtNode } from '../types';
import { countTokens } from '../utils';
import { canvasLayoutBounds, planCanvasLayout, type CanvasLayoutOptions } from './canvas-layout';
import { COLLAPSED_LAYOUT_HEIGHT, LAYOUT_H_GAP } from './constants';
import { rulerSourceHandle } from './edge-anchors';
import { edgeRelation, referenceRangeHandle } from './graph';
import { makeNode } from './import-chat';
import { nodeHeight } from './layout';
import { copyNodeGroup } from './node-copy';
import { currentHighlights } from './question-passages';

interface Run { nodeIds: string[]; answer: string }

const endpoint = (node: ThoughtNode) => node.data.question.replace(/\s+/g, ' ').trim().slice(0, 60);

function ordinaryTurn(source: ThoughtNode[], answer: string, lang: 'zh' | 'en') {
  const head = source[0];
  const question = [endpoint(head), endpoint(source[source.length - 1])].filter(Boolean).join(' → ');
  const quotes = source.flatMap(n => currentHighlights(n.data)).map(h => `> ${h.text}`);
  const title = lang === 'zh' ? '**高光（原文保真）**' : '**Highlights (verbatim)**';
  const response = quotes.length ? `${answer}\n\n---\n${title}\n${quotes.join('\n')}` : answer;
  const node = makeNode(question, response);
  node.position = { ...head.position };
  node.data.isCollapsed = false;
  node.data.createdAt = new Date().toISOString();
  node.data.tokenCount = countTokens(`${question}\n${response}`);
  return node;
}

/** Keep independent wires intact. A range on a replaced passage cannot
 * become permission to send the whole generated answer. */
function copyWires(edges: ThoughtEdge[], byId: Map<string, ThoughtNode>, replacements: Map<string, string>) {
  const seen = new Set<string>();
  return edges.flatMap(edge => {
    if (!byId.has(edge.source) || !byId.has(edge.target)) return [];
    const source = replacements.get(edge.source);
    const target = replacements.get(edge.target);
    if (!source && !target) return [edge];
    if (source && source === target) return [];
    const range = referenceRangeHandle(edge, byId.get(edge.target));
    if (source && range) return [];
    const mark = range ?? rulerSourceHandle(edge.sourceHandle);
    const key = JSON.stringify([source ?? edge.source, target ?? edge.target, source ? null : mark, edgeRelation(edge)]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [source && mark ? { ...edge, sourceHandle: 'continue' } : edge];
  });
}

/** Build off-store. Source ids and provisional layout measurements never enter a saved turn. */
export async function planCondensedCopy(
  nodes: ThoughtNode[], edges: ThoughtEdge[], runs: Run[], lang: 'zh' | 'en', options: CanvasLayoutOptions,
) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const replacements = new Map<string, string>();
  const turns: ThoughtNode[] = [];
  for (const { nodeIds, answer } of runs) {
    const source = nodeIds.map(id => byId.get(id)).filter((n): n is ThoughtNode => !!n);
    if (!source.length || source.length !== nodeIds.length || nodeIds.some(id => replacements.has(id))) return;
    const turn = ordinaryTurn(source, answer, lang);
    turns.push(turn);
    for (const id of nodeIds) replacements.set(id, turn.id);
  }
  if (!turns.length) return;
  const rest = copyNodeGroup(nodes.filter(n => !replacements.has(n.id)), copyWires(edges, byId, replacements), { replacements });
  const copies = [...turns, ...rest.nodes];

  // The new cards have no DOM measurement yet. Leave a row for multiline
  // Markdown and quotes during placement only. The card remains auto-sized.
  const footprints = copies.map(n => n.data.stepKind || n.height || n.measured?.height ? n
    : { ...n, measured: { height: nodeHeight(n) + COLLAPSED_LAYOUT_HEIGHT } });
  const layout = await planCanvasLayout(footprints, rest.edges, options);
  if (layout.error) return { error: layout.error };
  const original = canvasLayoutBounds(nodes)!;
  const bounds = canvasLayoutBounds(layout.nodes)!;
  const dx = original.x + original.width + LAYOUT_H_GAP - bounds.x;
  const dy = original.y - bounds.y;
  const placed = layout.nodes.map((n, i) => {
    const node = { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } };
    if (copies[i] !== footprints[i]) delete node.measured;
    return node;
  });
  return { nodes: placed, edges: rest.edges };
}
