import type { Attachment, ThoughtData, ThoughtEdge, ThoughtNode } from '../../types';
import type { OverviewRulerMark } from '../overview-ruler';
import { currentStructure, lineAt, ordered, paragraphs, rulerLabel, spans, structureProblem, type Structure } from './model';
import { conversationFile, conversationOffsets } from './conversation';

export interface SectionTarget {
  ranges?: import('./model').Passage[];
  /** A locator in the original text. It survives renaming the section in the directory. */
  line: string;
  offset: number;
  before?: string;
  after?: string;
  y?: number;
}

const cache = new WeakMap<Structure, { file: string; marks: OverviewRulerMark[] }>();

function handle(file: Attachment, id: string, start: number) {
  if (file.id) return 'ruler/chapter/' + encodeURIComponent(file.id) + '/attachment/' + encodeURIComponent(id);
  // Preserve pre-existing Markdown connections even after renaming a chapter.
  if (/^ruler\/chapter\/\/(?:question|response)\/[^/]+$/.test(id)) return id;
  const turn = start < conversationOffsets(file).answerStart ? 'question' : 'response';
  return 'ruler/chapter//' + turn + '/' + encodeURIComponent(id);
}

export function structureMarks(file: Attachment) {
  const index = currentStructure(file);
  if (!index) return [];
  const cached = cache.get(index);
  if (cached?.file === file.id) return cached.marks;
  if (structureProblem(index)) return [];
  const entries = ordered(index.sections).filter(row => !row.disabled);
  const { questionEnd, answerStart } = file.id ? { questionEnd: 0, answerStart: 0 } : conversationOffsets(file);
  let questionDepth = 10, answerDepth = 10;
  for (const row of entries) {
    if (row.start < answerStart) questionDepth = Math.min(questionDepth, row.depth);
    else answerDepth = Math.min(answerDepth, row.depth);
  }
  const ends = spans(index);
  const lines = paragraphs(index.body), positions = index.lines ?? [];
  const ordinals = Array<number>(10).fill(0);
  const marks: OverviewRulerMark[] = [];
  for (const row of entries) {
    const n = lineAt(lines, row.start);
    const line = lines[n];
    if (!line) continue;
    const page = positions[lineAt(positions, row.start)];
    const id = handle(file, row.id, row.start);
    const question = row.start < answerStart;
    const offset = question ? 0 : answerStart;
    const length = question ? questionEnd : index.body.length - offset;
    const end = ends.get(row.id)!;
    marks.push({ id, attachmentId: file.id || undefined, text: row.title, page: page?.page, source: question ? 'question' : undefined,
      fraction: page ? (page.page - 1 + page.y) / Math.max(1, file.numPages ?? 0, positions.at(-1)!.page)
        : (row.start - offset) / Math.max(1, length),
      section: { line: line.text, offset: Math.max(0, row.start - line.start),
        ranges: row.ranges ?? (!file.id ? [{ start: row.start, end }] : undefined), before: lines[n - 1]?.text.slice(-48),
        after: lines[n + 1]?.text.slice(0, 48), y: page?.y },
      chapter: { kind: row.depth === (question ? questionDepth : answerDepth) ? 'chapter' : 'section', depth: row.depth,
        label: rulerLabel(row.rulerLabel), ordinal: ordinals[row.depth]++, start: row.start - offset, end: end - offset },
    });
  }
  cache.set(index, { file: file.id, marks });
  return marks;
}

export function hiddenMarks(data: ThoughtData, marks: OverviewRulerMark[]) {
  const prefs = data.rulerOptions;
  const ids = new Set<string>();
  const files = data.attachments ?? [];
  for (const file of data.conversationStructure ? [...files, conversationFile(data)] : files) {
    for (const row of currentStructure(file)?.sections ?? []) {
      if (row.hidden && !row.disabled) ids.add(handle(file, row.id, row.start));
    }
  }
  if (prefs) for (const mark of marks) {
    if (prefs.hidden || (mark.chapter ? prefs.noHeadings || prefs.excludedDepths?.includes(mark.chapter.depth)
      || (mark.chapter.kind === 'chapter' ? prefs.noChapters : prefs.noSections) : prefs.noHighlights)) ids.add(mark.id);
  }
  return ids;
}

const unfolded = { nodes: new Set<string>(), edges: new Set<string>() };

/** Fold a private branch only. A second path from outside the affected subgraph
 * keeps the shared destination and everything after it accessible. */
export function foldedBranches(nodes: ThoughtNode[], edges: ThoughtEdge[], filter: (data: ThoughtData) => Set<string>) {
  if (!edges.some(edge => edge.data?.chapterHandle || edge.data?.highlightHandle || edge.sourceHandle?.startsWith('ruler/'))) return unfolded;
  const masked = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (!node.data.rulerOptions && !node.data.conversationStructure && !node.data.attachments?.some(file => file.readingStructure)) continue;
    const ids = filter(node.data);
    if (ids.size) masked.set(node.id, ids);
  }
  if (!masked.size) return unfolded;
  const cut = new Set<string>(), seeds = new Set<string>();
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.hidden) continue;
    const handle = edge.data?.chapterHandle ?? edge.data?.highlightHandle ?? edge.sourceHandle;
    if (handle && masked.get(edge.source)?.has(handle)) {
      cut.add(edge.id);
      seeds.add(edge.target);
    } else {
      const next = outgoing.get(edge.source) ?? [];
      next.push(edge.target);
      outgoing.set(edge.source, next);
    }
  }
  if (!cut.size) return unfolded;
  const visit = (start: Set<string>) => {
    for (const id of start) for (const next of outgoing.get(id) ?? []) start.add(next);
    return start;
  };
  const candidates = visit(new Set(seeds));
  const reachable = new Set<string>();
  for (const edge of edges) {
    if (edge.hidden || cut.has(edge.id)) continue;
    if (!candidates.has(edge.source) && candidates.has(edge.target)) reachable.add(edge.target);
  }
  // A document can appear on a cycle of cross-references back to itself.
  for (const edge of edges) if (cut.has(edge.id) && candidates.has(edge.source) && !seeds.has(edge.source)) reachable.add(edge.source);
  for (const id of visit(reachable)) candidates.delete(id);
  for (const edge of edges) if (candidates.has(edge.source) || candidates.has(edge.target)) cut.add(edge.id);
  return { nodes: candidates, edges: cut };
}
