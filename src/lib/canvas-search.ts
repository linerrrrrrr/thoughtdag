import type { ThoughtNode } from '../types';
import { isRunnableKind } from '../types';
import { currentHighlights } from './question-passages';
import { shownGuidance } from './prompt-queue/canvas-data';

// Canvas-wide exact search, entirely local: every field a user might
// remember lives in node data already (questions, active answers, Markdown
// bodies, highlight texts, link titles, attachment names, plaque
// summaries). No index, no server, no cost — a substring scan over a few
// hundred nodes is a millisecond job. Semantic recall is a later, separate,
// explicitly-invoked layer; this one is the deterministic ground truth.

export interface SearchHit {
  nodeId: string;
  kind: NonNullable<ThoughtNode['data']['stepKind']> | 'qa';
  archived: boolean;
  /** total occurrences across all searched fields of this node */
  count: number;
  /** ~40 chars of context either side of the first match */
  snippet: string;
  /** offset of the match inside `snippet` (for highlighting) */
  matchStart: number;
  matchLen: number;
}

export function canvasNodeKind(n: ThoughtNode): SearchHit['kind'] {
  const k = n.data.stepKind;
  if (k === 'todo' || k === 'folder') return k;
  if (isRunnableKind(k) || k === 'markdown' || k === 'file' || k === 'link' || k === 'frame') return k;
  return 'qa';
}

function countIn(haystack: string, needle: string): number {
  let c = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) { c += 1; i = haystack.indexOf(needle, i + needle.length); }
  return c;
}

function snippetAround(text: string, at: number, len: number): { snippet: string; matchStart: number } {
  const lead = 40;
  const start = Math.max(0, at - lead);
  const end = Math.min(text.length, at + len + 60);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  // No whitespace normalization here: it would shift matchStart out from
  // under the highlight. CSS collapses runs of whitespace in display anyway.
  return {
    snippet: prefix + text.slice(start, end) + suffix,
    matchStart: prefix.length + (at - start),
  };
}

export function searchCanvas(nodes: ThoughtNode[], rawQuery: string): SearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const n of nodes) {
    const d = n.data;
    // fields in the order a user most likely remembers them
    const fields: string[] = [
      ...(d.stepKind === 'folder' ? [d.displayName || ''] : []),
      ...(d.stepKind === 'todo' ? [d.displayName || '', ...(d.todo?.turns ?? []).flatMap(turn => {
        const active = turn.versions[turn.index];
        return active ? [active.question, active.answer] : [];
      }), ...(d.todo?.groups ?? []).flatMap(group => group.items.map(item => item.detail || ''))] : []),
      d.question ?? '',
      d.mindMap?.body ?? '',
      d.response ?? '',
      ...shownGuidance(d).flatMap(record => [record.text, ...record.attachments.map(file => file.name)]),
      ...currentHighlights(d).map((h) => h.text),
      d.linkTitle ?? '',
      ...(d.attachments ?? []).map((a) => a.name),
      d.summaries?.[d.responseIndex] ?? d.summary ?? '',
    ];
    let count = 0;
    let first: { text: string; at: number } | null = null;
    for (const f of fields) {
      if (!f) continue;
      const lower = f.toLowerCase();
      const at = lower.indexOf(q);
      if (at === -1) continue;
      count += countIn(lower, q);
      if (!first) first = { text: f, at };
    }
    if (!first) continue;
    const { snippet, matchStart } = snippetAround(first.text, first.at, q.length);
    hits.push({
      nodeId: n.id,
      kind: canvasNodeKind(n),
      archived: !!d.archived,
      count,
      snippet,
      matchStart,
      matchLen: q.length,
    });
  }
  // live nodes before archived; more occurrences first within each group
  hits.sort((a, b) => Number(a.archived) - Number(b.archived) || b.count - a.count);
  return hits;
}
