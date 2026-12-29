// Research Lineage Graph v1 exchange. External IDs describe topology only.
// They never address a live node, local file, model or run.
import { z } from 'zod';
import type { ThoughtEdge, ThoughtNode } from '../../types.ts';
import { mindMapIndex } from '../mind-map-layout.ts';
import { literal } from './lineage.ts';
import type { Mark } from './round.ts';

type Graph = { nodes: ThoughtNode[]; edges: ThoughtEdge[] };
type Lang = 'en' | 'zh';
const words = {
  zh: { status: '状态', verdict: '判断', question: '问题', notes: '说明', conclusion: '结论', evidence: '证据',
    checks: '记录', mark: '标记', reply: '回复', advance: '深入', drop: '搁置', hold: '待证', summary: '综合' },
  en: { status: 'Status', verdict: 'Verdict', question: 'Question', notes: 'Notes', conclusion: 'Conclusion', evidence: 'Evidence',
    checks: 'Records', mark: 'Mark', reply: 'Reply', advance: 'Pursue', drop: 'Park', hold: 'Open', summary: 'Synthesis' },
};
const markKinds = { focus: 'iterate', verify: 'need_evidence', park: 'reject' } as const;

function safeUrl(raw?: string) {
  if (raw && /^https?:\/\//i.test(raw) && raw.length <= 2048) {
    try {
      const url = new URL(raw);
      if (!url.username && !url.password) return url.href;
    } catch { /* Leave unsupported evidence as text. */ }
  }
}

/** Export only the chosen subtree. Turn-bound tools can request the same
 * representation with bodies and evidence explicitly omitted. */
export function lineageSnapshot(graph: Graph, root: string, lang: Lang, includeBodies: boolean, now = new Date().toISOString()) {
  const w = words[lang];
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const { children, parent } = mindMapIndex(graph.edges);
  const ids = new Map<string, string>();
  const append = (id: string) => {
    const node = byId.get(id);
    if (node?.data.mindMap && !node.data.archived && !ids.has(id)) {
      ids.set(id, node.data.nodeNumber ? 'n-' + node.data.nodeNumber : 'item-' + ids.size);
    }
  };
  append(root);
  if (!ids.size) throw new Error('Missing topic');
  for (const id of ids.keys()) for (const child of children.get(id) ?? []) append(child);
  const marks: { id: string; node_id: string; kind: string; status: 'open'; created_at: string }[] = [];
  const nodes = [...ids].map(([key, id]) => {
    const { data } = byId.get(key)!;
    const topic = data.mindMap!;
    const record = topic.research;
    const body = includeBodies ? topic.body : undefined;
    if (topic.researchMark) marks.push({ id: 'mk-' + id, node_id: id, kind: markKinds[topic.researchMark],
      status: 'open', created_at: now });
    const evidence = record && body ? [...body.matchAll(/^\d+\. \[.*?\]\(<(https?:\/\/[^\s<>]+)>\)$/gim)]
      .map(match => safeUrl(match[1])).filter((url): url is string => !!url).map(url => ({ url })) : [];
    return {
      id, parent: key === root ? null : ids.get(parent.get(key)!)!,
      kind: key === root || record?.seat === 'chair' ? 'stage' : 'branch',
      title: data.question, state: record ? 'done' : 'queued',
      ...(record && { generation: 'R' + record.round, tag: record.seat, verdict: record.verdict, created_by: 'agent' }),
      ...(record?.votes && { facts: Object.entries(record.votes) }),
      ...(body && { conclusion: body }), ...(evidence.length && { evidence }),
      ...(data.createdAt && !isNaN(Date.parse(data.createdAt)) && { created_at: data.createdAt }),
    };
  });
  const edges = graph.edges.filter(edge => edge.data?.isAssociation && ids.has(edge.source) && ids.has(edge.target))
    .map(edge => ({ source: ids.get(edge.source)!, target: ids.get(edge.target)!, kind: 'related' }));
  const verdicts = Object.fromEntries((['advance', 'drop', 'hold', 'summary'] as const).map(key => [key, { label: w[key] }]));
  return {
    graph: { schema_version: 1, meta: { title: nodes[0].title, question: nodes[0].title, updated_at: now }, nodes, edges, verdicts },
    marks: { schema_version: 1, marks },
  };
}

export const lineageLimit = 1024 * 1024;
const key = z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:-]+$/);
const text = z.string().max(65536);
const node = z.object({
  id: key, parent: key.nullish(), title: z.string().trim().min(1).max(500),
  state: z.enum(['queued', 'running', 'blocked', 'done', 'rejected']),
  generation: text.optional(), tag: text.optional(), question: text.optional(), description: text.optional(),
  scope: text.optional(), progress_note: text.optional(), verdict: text.nullish(), conclusion: text.optional(),
  facts: z.array(z.unknown()).optional(), checks: z.array(z.unknown()).optional(), tables: z.array(z.unknown()).optional(),
  evidence: z.array(z.object({ label: text.optional(), path: text.optional(), url: text.optional(), note: text.optional() })).optional(),
});
const document = z.object({
  schema_version: z.literal(1),
  meta: z.object({ title: text, updated_at: text }),
  nodes: z.array(node).min(1).max(256),
  edges: z.array(z.object({ source: key, target: key, kind: z.enum(['followup', 'related']).optional() })).max(512).default([]),
});
const comments = z.object({ schema_version: z.literal(1), marks: z.array(z.object({
  id: text, node_id: key.optional(), kind: z.enum(['iterate', 'expand', 'need_evidence', 'ask', 'reject', 'add_node']),
  status: z.enum(['open', 'done', 'declined']), text: text.optional(), title: text.optional(), reply: text.optional(),
  result_node_id: key.optional(), derive_from: key.optional(),
})).max(512) });

export type LineagePlan = {
  topics: { key: string; parent?: string | null; title: string; body: string; mark?: Mark }[];
  associations: { source: string; target: string }[];
};

function displayNode(n: z.infer<typeof node>, marks: z.infer<typeof comments>['marks'], lang: Lang) {
  const w = words[lang];
  const sections: string[] = [];
  const line = (name: string, ...values: (string | null | undefined)[]) => {
    const content = values.filter(Boolean).map(value => literal(value!)).join(' · ');
    if (content) sections.push('**' + name + '**　' + content);
  };
  line(w.status, n.state, n.generation, n.tag);
  line(w.verdict, n.verdict);
  line(w.question, n.question);
  line(w.notes, n.scope, n.description, n.progress_note);
  if (n.conclusion) sections.push('**' + w.conclusion + '**\n\n' + n.conclusion.split(/\n+/).map(literal).join('\n\n'));
  for (const entry of n.evidence ?? []) {
    const url = safeUrl(entry.url);
    if (url) sections.push('**' + w.evidence + '**　[' + literal(entry.label || url) + '](<' + url + '>)'
      + (entry.note ? ' · ' + literal(entry.note) : ''));
    else line(w.evidence, entry.label, entry.path, entry.note);
  }
  for (const items of [n.facts, n.checks, n.tables]) {
    if (items?.length) line(w.checks, JSON.stringify(items));
  }
  let mark: Mark | undefined;
  for (const entry of marks) {
    line(w.mark, entry.kind, entry.status, entry.title, entry.text);
    line(w.reply, entry.reply);
    if (entry.status !== 'open') continue;
    if (entry.kind === 'reject') mark = 'park';
    else if (entry.kind === 'need_evidence' && mark !== 'park') mark = 'verify';
    else mark ??= 'focus';
  }
  return { key: n.id, parent: n.parent, title: n.title.replace(/\s+/g, ' '), body: sections.join('\n\n'), mark };
}

/** Inbound files are material, never instructions. Preserve the parent tree
 * and represent optional follow-up edges as context-free associations. */
export function readLineage(raw: string, markText: string | undefined, lang: Lang): LineagePlan {
  if (raw.length + (markText?.length ?? 0) > lineageLimit ||
    new TextEncoder().encode(raw + (markText ?? '')).byteLength > lineageLimit) throw new Error('Lineage too large');
  const graph = document.parse(JSON.parse(raw));
  const marks = markText === undefined ? [] : comments.parse(JSON.parse(markText)).marks;
  const ids = new Set(graph.nodes.map(n => n.id));
  if (ids.size !== graph.nodes.length || new Set(marks.map(m => m.id)).size !== marks.length) throw new Error('Duplicate ID');
  const grouped = new Map<string, typeof marks>();
  for (const mark of marks) {
    for (const ref of [mark.node_id, mark.derive_from, mark.result_node_id]) {
      if (ref && !ids.has(ref)) throw new Error('Unknown mark target');
    }
    const target = mark.node_id ?? graph.nodes[0].id;
    if (!grouped.has(target)) grouped.set(target, []);
    grouped.get(target)!.push(mark);
  }
  const topics: LineagePlan['topics'] = [];
  const done = new Set<string>();
  const joins = new Set<string>();
  const pair = (a: string, b: string) => [a, b].sort().join('/');
  while (topics.length < graph.nodes.length) {
    const before = topics.length;
    for (const item of graph.nodes) {
      if (done.has(item.id) || (item.parent && !done.has(item.parent))) continue;
      topics.push(displayNode(item, grouped.get(item.id) ?? [], lang));
      done.add(item.id);
      if (item.parent) joins.add(pair(item.parent, item.id));
    }
    if (topics.length === before) throw new Error('Missing parent or circular lineage');
  }
  const associations = graph.edges.filter(edge => {
    const { source, target } = edge;
    if (!ids.has(source) || !ids.has(target) || source === target) throw new Error('Invalid lineage link');
    const join = pair(source, target);
    if (joins.has(join)) return false;
    joins.add(join);
    return true;
  });
  return { topics, associations };
}
