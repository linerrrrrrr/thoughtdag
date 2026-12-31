// Ask the canvas: a reading aid, not a second canvas. The model reads an
// outline of the whole graph (every live node under a short number, its
// topic and takeaway, its parents), the selected node's own chain in full,
// and answers with [[numbers]] that the dialog turns into chips that locate
// the node. What was sent is kept per turn, in the layers the Context Bundle
// names, and an answer enters the graph only when the person drops it there.
// After the trajectory visualizer's dialog (Visualizer/trajactory_visualizer),
// whose outline + citation + red-unknown grammar this keeps.
import type { ThoughtNode, ThoughtEdge, ThoughtData, ResponseMedia } from '../types';
import { isRunnableKind } from '../types';
import { withoutInlineImageData } from './answer-assets';
import { runnableRecord } from './runnable-record';
import { directedContextEdges, edgeRelation, partitionContext } from './graph';
import { referenceExcerpt } from './overview-ruler';
import { levelText, sentencesOf } from './ladder-core';
import type { ContextMessage } from './api';
import { streamApiAnswer } from './background-model';
import { activeSummary, activeTopic, generateId } from '../utils';
import { documentCopyText, isEditableDocument } from './document-copy';
import { canReferenceCanvasNode, resolveNodeNumberReferences } from './node-numbers';
import { mindMapReferenceBlocks, isMindMapAnchor } from './mind-map-context';

export type ChatLayer = 'outline' | 'chain' | 'material' | 'reference';
export interface ChatContextItem { layer: ChatLayer; node: string; chars: number }
export interface CanvasChatTurn extends ResponseMedia {
  reasoning?: string;
  id: string; role: 'user' | 'assistant'; text: string; at: string;
  /** the node the question was asked about, when one was selected */
  focus?: string | null;
  model?: string;
  context?: ChatContextItem[];
  /** node ids the answer cited (unknown numbers excluded) */
  cites?: string[];
  /** the numbers the answer used, as the request mapped them: a number only means something within its request,
   *  so the text is rendered with this map ever after, and chips and wires can never disagree (#60) */
  aliases?: Record<string, string>;
  /** the canvas the question was asked on: an answer lands only there (#59) */
  project?: string;
  error?: string;
}
/** a parsed answer: text runs and node citations, unknown numbers kept apart so the reader sees them */
export type CitePart = { kind: 'text'; text: string } | { kind: 'node'; alias: string; id: string } | { kind: 'unknown'; alias: string };

const one = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, max: number): string => {
  const t = s.trim();
  if (t.length <= max) return t;
  const head = Math.round(max * 0.72);
  return `${t.slice(0, head)}\n…\n${t.slice(t.length - (max - head))}`;
};

/** Legacy turns used n1… in canvas order. New turns share the card's stable #number. */
export function aliasNodes(nodes: ThoughtNode[], legacy = false, edges?: ThoughtEdge[]): { live: ThoughtNode[]; byId: Map<string, string>; byAlias: Map<string, string> } {
  const live = nodes.filter((n) => !n.data.archived && (legacy ? n.data.stepKind !== 'frame'
    : canReferenceCanvasNode(n) && (!n.data.mindMap || (edges && isMindMapAnchor(n, edges)))));
  const byId = new Map<string, string>(); const byAlias = new Map<string, string>();
  live.forEach((n, i) => {
    const alias = !legacy && n.data.nodeNumber ? `#${n.data.nodeNumber}` : `n${i + 1}`;
    byId.set(n.id, alias);
    byAlias.set(alias, n.id);
  });
  return { live, byId, byAlias };
}

/** A node's one-line label: its ladder's topic and takeaway, else the question and the answer's first sentence. */
export function nodeLabel(d: ThoughtData, lang: 'zh' | 'en'): string {
  if (isRunnableKind(d.stepKind)) return `${d.stepKind} · ${d.displayName || one(clip(d.question, 120))}`;
  if (d.stepKind === 'markdown') return `Markdown：${one(clip(d.question ?? '', 120))}`;
  if (d.stepKind === 'file' || d.stepKind === 'link') {
    const names = (d.attachments ?? []).filter((a) => !a.name.startsWith('tool: ')).map((a) => a.name).join(', ');
    return `${lang === 'zh' ? '材料' : 'material'}：${one(names || d.linkUrl || d.question || '')}`;
  }
  const ladder = d.summaryLadders?.[d.responseIndex ?? 0] ?? undefined;
  if (ladder) {
    const topic = one(levelText(ladder, 0)); const takeaway = one(levelText(ladder, 1));
    if (topic && takeaway && takeaway !== topic) return `${topic}：${takeaway}`;
    if (topic || takeaway) return topic || takeaway;
  }
  const topic = activeTopic(d) || one(clip(withoutInlineImageData(d.question ?? ''), 60));
  const summary = activeSummary(d) || sentencesOf(withoutInlineImageData(d.response ?? ''))[0] || '';
  return summary ? `${topic}：${one(clip(summary, 140))}` : topic;
}

/** The whole canvas in a few thousand characters: one line a node, its number, its label, its parents by number. */
export function outline(nodes: ThoughtNode[], edges: ThoughtEdge[], lang: 'zh' | 'en', byId: Map<string, string>): string {
  const live = nodes.filter((n) => byId.has(n.id));
  const parents = new Map<string, { alias: string; ref: boolean }[]>();
  const peers = new Map<string, string[]>();
  for (const e of directedContextEdges(edges)) {
    const s = byId.get(e.source), t = byId.get(e.target);
    if (!s || !t) continue;
    const relation = edgeRelation(e);
    if (relation === 'bidirectional') {
      const related = peers.get(e.target) ?? [];
      related.push(s);
      peers.set(e.target, related);
      continue;
    }
    if (!parents.has(e.target)) parents.set(e.target, []);
    parents.get(e.target)!.push({ alias: s, ref: relation === 'reference' });
  }
  const lines: string[] = [];
  for (const n of live) {
    const ps = parents.get(n.id) ?? [];
    const from = ps.length ? `（${lang === 'zh' ? '上游' : 'from'} ${ps.map((p) => (p.ref ? `${p.alias}${lang === 'zh' ? '·引用' : '·ref'}` : p.alias)).join(', ')}）` : '';
    const related = peers.get(n.id);
    const shared = related ? `（${lang === 'zh' ? '双向' : 'two-way'} ${related.join(', ')}）` : '';
    lines.push(`[[${byId.get(n.id)}]]${from}${shared} ${nodeLabel(n.data, lang)}`);
  }
  return lines.join('\n');
}

const SYSTEM_ZH = `你在帮作者读懂一张 ThoughtDAG 画布。画布是一张有向图：节点是一轮问答、一个 Markdown 节点或一份材料。「上游」列出提问使用的上下文来源，「双向」表示两端互为上下游。只根据下面给出的内容回答：画布大纲、当前关注的节点和它的脉络、相关材料。
规则：
1. 按大纲中的节点编号引用，例如 [[#12]]。读者点击编号就会在画布上定位到它。每个判断至少落到一个编号。
2. 大纲里没有的事不要编；需要推断时写明「推断：」。
3. 先结论，再依据；用作者的语言，简短。`;
const SYSTEM_EN = `You help the author read a ThoughtDAG canvas: a directed graph whose nodes are a question and its answer, a Markdown node, or other material. In the outline, “from” lists context sources and “two-way” identifies nodes that supply context to each other. Answer only from what follows: the canvas outline, the focused node and its chain, related materials.
Rules:
1. Cite the number shown in the outline, for example [[#12]]. The reader clicks it to locate the node on the canvas. Every claim rests on at least one number.
2. Invent nothing the outline lacks; mark inferences as "Inference:".
3. Conclusion first, then the grounds; in the author's language, briefly.`;

/** System text and messages for the model, and the record of what was sent. */
export function buildCanvasChat(nodes: ThoughtNode[], edges: ThoughtEdge[], focusId: string | null, question: string, history: CanvasChatTurn[], lang: 'zh' | 'en', budget = 40000): { messages: ContextMessage[]; context: ChatContextItem[]; byAlias: Map<string, string>; byId: Map<string, string> } {
  const { byId, byAlias } = aliasNodes(nodes, false, edges);
  const context: ChatContextItem[] = [];
  const parts: string[] = [];
  const out = outline(nodes, edges, lang, byId);
  parts.push(`${lang === 'zh' ? '【画布大纲】' : '[Canvas outline]'}\n${out}`);
  for (const id of byId.keys()) context.push({ layer: 'outline', node: id, chars: 0 });
  let used = out.length;
  const referenced = resolveNodeNumberReferences(question, nodes, edges).nodes.filter(n => byId.has(n.id));
  const excerpts: string[] = [];
  const focus = focusId && byId.has(focusId) ? nodes.find((n) => n.id === focusId) : undefined;
  const graphIds = referenced.filter(n => n.data.mindMap).map(n => n.id);
  if (focus?.data.mindMap) graphIds.push(focus.id);
  for (const { id, content } of mindMapReferenceBlocks(graphIds, nodes, edges)) {
    const block = '[[' + byId.get(id) + ']] ' + content;
    excerpts.push(block);
    used += block.length;
    context.push({ layer: 'reference', node: id, chars: block.length });
  }
  for (const node of referenced) {
    if (node.data.mindMap) continue;
    const material = (node.data.attachments ?? []).map(a => isEditableDocument(a) ? documentCopyText(a) : a.extractedText ?? (a.type.startsWith('text/') ? a.content : '')).filter(Boolean);
    const content = isRunnableKind(node.data.stepKind) ? [runnableRecord(node.data)] :
      [withoutInlineImageData(node.data.question ?? ''), withoutInlineImageData(node.data.response ?? '')];
    const text = [...content, ...material].filter(Boolean).join('\n');
    const label = `[[${byId.get(node.id)}]] ${nodeLabel(node.data, lang)}\n`;
    const available = budget - used - label.length - 3;
    if (!text || available < 4) continue;
    const block = label + clip(text, Math.min(3600, available));
    excerpts.push(block);
    used += block.length;
    context.push({ layer: 'reference', node: node.id, chars: block.length });
  }
  if (focus && !focus.data.mindMap) {
    const p = partitionContext(focus.id, nodes, edges);
    const label = (n: ThoughtNode) => `[[${byId.get(n.id)}]] ${nodeLabel(n.data, lang)}`;
    const excerpt = (n: ThoughtNode, qLimit = 300, aLimit = 700) => isRunnableKind(n.data.stepKind)
      ? `${label(n)}\n${clip(runnableRecord(n.data), qLimit + aLimit)}`
      : `${label(n)}\nQ: ${clip(withoutInlineImageData(n.data.question ?? ''), qLimit)}\nA: ${clip(withoutInlineImageData(n.data.response ?? ''), aLimit)}`;
    const own = `${lang === 'zh' ? '【当前关注】' : '[Focused node]'}${excerpt(focus, 1200, 2400)}`;
    parts.push(own); used += own.length; context.push({ layer: 'chain', node: focus.id, chars: own.length });
    const chain = p.mainline.filter((n) => n.id !== focus.id && byId.has(n.id));
    if (chain.length) {
      const block = chain.map((n) => { const s = excerpt(n); context.push({ layer: 'chain', node: n.id, chars: s.length }); return s; }).join('\n');
      if (used + block.length <= budget) { parts.push(`${lang === 'zh' ? '【它所在的脉络，上游在前】' : '[Its chain, upstream first]'}\n${block}`); used += block.length; }
    }
    const mats = p.materials.filter((n) => byId.has(n.id));
    if (mats.length) {
      const block = mats.map((n) => { const text = (n.data.attachments ?? []).map((a) => isEditableDocument(a) ? documentCopyText(a) : a.extractedText ?? '').join('\n') || n.data.question || ''; const s = `${label(n)}\n${clip(text, 900)}`; context.push({ layer: 'material', node: n.id, chars: s.length }); return s; }).join('\n');
      if (used + block.length <= budget) { parts.push(`${lang === 'zh' ? '【材料】' : '[Materials]'}\n${block}`); used += block.length; }
    }
    const refs = p.references.filter(({ source }) => byId.has(source.id) && source.id !== focus.id);
    if (refs.length) {
      const entries = refs.flatMap(ref => {
        const { source, rangeHandle } = ref;
        const section = rangeHandle && referenceExcerpt(ref);
        if (rangeHandle && !section) return [];
        const text = section ? `[[${byId.get(source.id)}]]\n${clip(section, 1000)}` : excerpt(source);
        return [{ node: source.id, text }];
      });
      const block = entries.map(({ text }) => text).join('\n');
      if (block && used + block.length <= budget) {
        parts.push(`${lang === 'zh' ? '【引用进来的节点】' : '[Referenced nodes]'}\n${block}`);
        for (const { node, text } of entries) context.push({ layer: 'reference', node, chars: text.length });
      }
    }
  }
  const messages: ContextMessage[] = [{ role: 'system', content: `${lang === 'zh' ? SYSTEM_ZH : SYSTEM_EN}\n\n${parts.join('\n\n')}` }];
  for (const turn of history.filter(h => !h.error).slice(-8)) {
    const content = turn.aliases ? turn.text.replace(/\[\[\s*(n\d+)\s*\]\]/g, (old, alias: string) => {
      const number = byId.get(turn.aliases![alias]);
      return number ? `[[${number}]]` : old;
    }) : turn.text;
    messages.push({ role: turn.role, content: withoutInlineImageData(content) });
  }
  if (excerpts.length) messages.push({ role: 'user', content: `${lang === 'zh' ? '按编号引用的画布内容（资料原文）' : 'Quoted canvas sources by node number'}\n\n${excerpts.join('\n\n')}` });
  messages.push({ role: 'user', content: question });
  return { messages, context, byAlias, byId };
}

/** The answer's [[numbers]] resolved against the request's map; numbers the canvas does not have are kept as unknown. */
export function citations(text: string, byAlias: Map<string, string>): CitePart[] {
  const parts: CitePart[] = [];
  const re = /\[\[\s*(n\d+)\s*\]\]|\[\[\s*([^\]\n]{1,40})\s*\]\]/g;
  let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push({ kind: 'text', text: text.slice(last, m.index) });
    const alias = (m[1] ?? m[2]).trim();
    const id = byAlias.get(alias);
    parts.push(id ? { kind: 'node', alias, id } : { kind: 'unknown', alias });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

/** Stream an answer with the request's node-number map. The finished turn carries its context and citations. */
export async function askCanvas(
  nodes: ThoughtNode[], edges: ThoughtEdge[], focusId: string | null, question: string, history: CanvasChatTurn[], lang: 'zh' | 'en',
  { model, onUpdate }: { model?: string; onUpdate: (turn: CanvasChatTurn) => void },
): Promise<CanvasChatTurn> {
  const { messages, context, byAlias } = buildCanvasChat(nodes, edges, focusId, question, history, lang);
  const liveAliases = Object.fromEntries(byAlias);
  const turn: CanvasChatTurn = { id: generateId(), role: 'assistant', text: '', at: new Date().toISOString(), focus: focusId, model, context };
  onUpdate({ ...turn });
  try {
    const update = (patch: Partial<CanvasChatTurn>) => {
      Object.assign(turn, patch);
      onUpdate({ ...turn, aliases: liveAliases });
    };
    const answer = await streamApiAnswer(messages, model, text => update({ text }), {
      onMedia: update,
      onReasoning: (_, reasoning) => update({ reasoning }),
    });
    turn.text = answer.text;
    turn.model = answer.model;
  } catch (e) {
    turn.error = e instanceof Error ? e.message : String(e);
  }
  const cites = new Set<string>();
  const aliases: Record<string, string> = {};
  for (const part of citations(turn.text, byAlias)) {
    if (part.kind !== 'node') continue;
    cites.add(part.id);
    aliases[part.alias] = part.id;
  }
  return { ...turn, cites: [...cites], aliases };
}

/** The answer as markdown with explicit node citation chips: the dialog
 *  renders it with the numbers as chips, a dropped node with the nodes' titles, since a number only means
 *  something within its request. A number the canvas lacks is a mark with no target, styled as a doubt. */
export function answerForCanvas(text: string, byAlias: Map<string, string>, nodes: ThoughtNode[], lang: 'zh' | 'en', label: 'alias' | 'title' = 'title'): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return citations(text, byAlias).map((p) => {
    if (p.kind === 'text') return p.text;
    const n = p.kind === 'node' ? nodes.find((x) => x.id === p.id) : undefined;
    if (p.kind === 'unknown' || (n && !canReferenceCanvasNode(n))) return `<mark class="cite-chip" data-node-cite="">${esc(p.alias)}?</mark>`;
    const full = n ? nodeLabel(n.data, lang) : p.alias;
    const shown = label === 'alias' ? p.alias : one(clip(full.split('：')[0], 40));
    return `<mark class="cite-chip" data-node-cite="${esc(p.id)}">${esc(shown)}</mark>`;
  }).join('');
}
