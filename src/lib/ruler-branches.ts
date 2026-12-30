import type { ThoughtEdge } from '../types';
import type { OverviewRulerMark, OverviewRulerTick } from './overview-ruler';
import { chapterReferenceHandle, isHighlightRulerHandle, referenceRangeHandle } from './graph';

export type RulerStack = OverviewRulerMark[];
export type RulerStacks = Map<string, RulerStack>;

export function indexRulerStacks(ticks: OverviewRulerTick[]): RulerStacks {
  const index: RulerStacks = new Map();
  for (const { members } of ticks) if (members) for (const mark of members) index.set(mark.id, members);
  return index;
}

export function rulerLinkHandle(edge: ThoughtEdge) {
  return referenceRangeHandle(edge) ?? edge.sourceHandle;
}

/** Merge an addition in reading order without moving unrelated inputs, or
 * replacing any saved edge that already has its own edited prompt. */
export function appendRulerLinks(edges: ThoughtEdge[], added: ThoughtEdge[], order?: string[]) {
  if (!order || !added.length) return [...edges, ...added];
  const { source, target } = added[0];
  const rank = new Map(order.map((id, i) => [id, i]));
  const result = [...edges, ...added];
  const slots: number[] = [];
  const rows: { edge: ThoughtEdge; index: number }[] = [];
  result.forEach((edge, i) => {
    if (edge.source !== source || edge.target !== target) return;
    const handle = rulerLinkHandle(edge);
    if (!handle) return;
    const index = rank.get(handle);
    if (index === undefined) return;
    slots.push(i);
    rows.push({ edge, index });
  });
  rows.sort((a, b) => a.index - b.index);
  slots.forEach((slot, i) => { result[slot] = rows[i].edge; });
  return result;
}

/** Group only the drawing. Each selected passage retains its own prompt,
 * range, context semantics and undo identity in the saved graph. */
export function rulerWires(edges: ThoughtEdge[], sources: ReadonlyMap<string, RulerStacks>) {
  const groups = new Map<string, string[]>();
  if (!sources.size) return { edges, groups };
  const arrivals = new Map<RulerStack, Map<string, ThoughtEdge>>();
  const visible: ThoughtEdge[] = [];
  for (const edge of edges) {
    const handle = rulerLinkHandle(edge);
    const stack = handle && !edge.hidden && sources.get(edge.source)?.get(handle);
    if (!stack) { visible.push(edge); continue; }
    let targets = arrivals.get(stack);
    if (!targets) arrivals.set(stack, targets = new Map());
    const pair = JSON.stringify([edge.source, edge.target]);
    const lead = targets.get(pair);
    if (!lead) {
      targets.set(pair, edge);
      visible.push(edge);
    } else {
      const ids = groups.get(lead.id) ?? [lead.id];
      ids.push(edge.id);
      groups.set(lead.id, ids);
    }
  }
  return { edges: visible.length === edges.length ? edges : visible, groups };
}

export function comparePassages(a: OverviewRulerMark, b: OverviewRulerMark) {
  return a.fraction - b.fraction || (a.pdfRect?.[0] ?? 0) - (b.pdfRect?.[0] ?? 0);
}

const numbers = new WeakMap<OverviewRulerMark[], Map<string, string>>();
export function passageNumbers(marks: OverviewRulerMark[]) {
  const cached = numbers.get(marks);
  if (cached) return cached;
  const labels = new Map<string, string>();
  let chapter = 0, section = 0, highlight = 0;
  for (const mark of [...marks].sort(comparePassages)) {
    if (mark.chapter?.kind === 'chapter') { chapter++; section = 0; }
    labels.set(mark.id, !mark.chapter ? String(++highlight) : mark.chapter.kind === 'chapter'
      ? String(chapter).padStart(2, '0') : (chapter ? String(chapter).padStart(2, '0') + '.' : '') + (++section));
  }
  numbers.set(marks, labels);
  return labels;
}

export function isBranchInput(edge: ThoughtEdge) {
  return !!chapterReferenceHandle(edge) || isHighlightRulerHandle(edge.sourceHandle);
}
