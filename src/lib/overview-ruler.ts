import type { Attachment, Highlight, ThoughtData } from '../types';
import { isRunnableKind } from '../types';
import { documentCopyText, isEditableDocument } from './document-copy';
import { attachmentHighlights, proseOccurrences, renderedHighlightText } from './highlight-match';
import { isNotebook } from './notebook';
import { isPdfPointNote } from './pdf-mark';
import { isChapterRulerHandle } from './graph';
import { isMarkdownAttachment, markdownChapterMarks, type RulerChapter } from './ruler-chapters';
import { rulerGeometry } from './canvas-dimensions';
import { documentChapterRanges, isDocumentOutlineCurrent, validateDocumentChapters } from './document-outline';

export { isChapterRulerHandle } from './graph';
export { rulerGeometry } from './canvas-dimensions';

export interface OverviewRulerMark {
  id: string;
  /** Relative position in the source, used when the passage has no mounted layout. */
  fraction: number;
  text: string;
  source?: Highlight['source'];
  color?: string;
  page?: number;
  attachmentId?: string;
  /** Stable ID inside a PDF or rich document's own highlight index. */
  documentMarkId?: string;
  /** Zero-based among visible occurrences of this passage in its own text. */
  occurrence?: number;
  chapter?: RulerChapter;
  /** Verified saved-body destination, independent of whether any text is highlighted. */
  documentAnchor?: { blockId?: string; outlineBlockId?: string; sourceKey?: string; text: string;
    /** UTF-16 position in the original complete block text, never in its display title. */
    offset?: number; page?: number; prefix?: string; suffix?: string; y?: number; occurrence?: number; occurrences?: number };
}

export interface OverviewRulerTick { mark: OverviewRulerMark; left: number; top: number; width: number }
const tickCache = new WeakMap<OverviewRulerMark[], { trackHeight: number; ticks: OverviewRulerTick[] }>();

/** The two sweeps spread a cluster above and below its original location.
 * Roomy passages keep their measured positions. A full rail divides its
 * remaining height evenly while preserving a separate port for each mark. */
export function overviewRulerTicks(marks: OverviewRulerMark[], trackHeight: number,
  measured?: ReadonlyMap<string, number>): OverviewRulerTick[] {
  const previous = !measured?.size ? tickCache.get(marks) : undefined;
  if (previous?.trackHeight === trackHeight) return previous.ticks;
  const ticks = marks.map(mark => ({ mark, left: 0, width: rulerGeometry.tickWidth,
    top: measured?.get(mark.id) ?? mark.fraction * trackHeight })).sort((a, b) => a.top - b.top);
  const spacing = Math.min(rulerGeometry.hitHeight, trackHeight / Math.max(1, ticks.length - 1));
  const forward: number[] = [];
  for (let i = 0; i < ticks.length; i++) {
    forward.push(Math.max(ticks[i].top, i ? forward[i - 1] + spacing : 0));
  }
  let backward = trackHeight;
  for (let i = ticks.length - 1; i >= 0; i--) {
    backward = Math.min(ticks[i].top, backward);
    const bottom = trackHeight - (ticks.length - 1 - i) * spacing;
    ticks[i].top = Math.min(bottom, Math.max(i * spacing, (forward[i] + backward) / 2));
    backward -= spacing;
  }
  if (!measured?.size) tickCache.set(marks, { trackHeight, ticks });
  return ticks;
}

const PREFIX = 'ruler/';
const cache = new WeakMap<ThoughtData, OverviewRulerMark[]>();
const visibleCache = new WeakMap<ThoughtData, OverviewRulerMark[]>();
const encode = encodeURIComponent;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function isOverviewRulerHandle(id: string | null | undefined): boolean {
  return isChapterRulerHandle(id) || (typeof id === 'string' && /^ruler\/(?:text\/[^/]*\/[^/]+\/\d+|mark\/[^/]+\/[^/]+)$/.test(id));
}

/** Older conversations also exposed an answer tick on any attachment that
 * repeated the passage. Keep wires from those aliases on the saved highlight. */
export function resolveRulerHandle(data: ThoughtData, handle?: string | null): string | undefined {
  if (!handle || !isOverviewRulerHandle(handle)) return;
  const marks = overviewRulerMarks(data);
  if (marks.some(mark => mark.id === handle)) return handle;
  const [, kind, file, highlight, occurrence] = handle.split('/');
  if (kind !== 'text' || !file || !data.attachments?.some(att => encode(att.id) === file)
    || ['file', 'markdown', 'link'].includes(data.stepKind ?? '')) return;
  const body = `${PREFIX}text//${highlight}/`;
  const answerMarks = marks.filter(mark => !mark.source && mark.id.startsWith(body));
  return answerMarks.find(mark => mark.id === body + occurrence)?.id ?? answerMarks[0]?.id;
}

export function remapOverviewRulerHandle(id: string, attachmentIds: ReadonlyMap<string, string>, highlightIds: ReadonlyMap<string, string>): string {
  if (!isOverviewRulerHandle(id)) return id;
  const [, kind, attachmentId, markId, occurrence] = id.split('/');
  // Compare encoded IDs so even an unrecognized imported escape sequence is preserved.
  const remap = (value: string, map: ReadonlyMap<string, string>) => {
    for (const [from, to] of map) if (encode(from) === value) return encode(to);
    return value;
  };
  if (kind === 'chapter') return `${PREFIX}chapter/${remap(attachmentId, attachmentIds)}/${markId}/${occurrence}`;
  return kind === 'text'
    ? `${PREFIX}text/${remap(attachmentId, attachmentIds)}/${remap(markId, highlightIds)}/${occurrence}`
    : `${PREFIX}mark/${remap(attachmentId, attachmentIds)}/${markId}`;
}

function textSection(source: string, highlights: Highlight[], attachmentId?: string, turn?: Highlight['source'],
  chapters: OverviewRulerMark[] = [], measureUnmarked = false) {
  const applicable = highlights.filter(mark => mark.source === turn && mark.text.trim() && (!mark.attachmentId || mark.attachmentId === attachmentId));
  if ((!applicable.length && !measureUnmarked) || !source.trim()) return { length: source.length, marks: chapters };
  const rendered = renderedHighlightText(source);
  const result = [...chapters];
  for (const mark of applicable) {
    const needle = mark.text.replace(/\s+/g, ' ').trim();
    let occurrence = 0;
    for (const index of proseOccurrences(rendered, needle)) {
      result.push({
        id: `${PREFIX}text/${encode(attachmentId ?? '')}/${encode(mark.id)}/${occurrence}`,
        fraction: (index + needle.length / 2) / rendered.text.length, text: mark.text, source: mark.source, attachmentId, occurrence,
      });
      occurrence++;
    }
  }
  return { length: rendered.text.length, marks: result };
}

function attachmentText(attachment: Attachment): string {
  if (isEditableDocument(attachment)) return documentCopyText(attachment);
  if (attachment.type.startsWith('image/') || attachment.type === 'text/html' || isNotebook(attachment)) return attachment.extractedText ?? '';
  return attachment.content ?? '';
}

function documentMarks(att: Attachment): OverviewRulerMark[] {
  const prefix = `${PREFIX}mark/${encode(att.id)}/`;
  const marks: OverviewRulerMark[] = [];
  // The native format stores separate paragraph ranges. One pen gesture owns one port.
  const strokes = new Map<string, OverviewRulerMark>();
  for (const mark of att.documentHighlights ?? []) {
    if (!Number.isFinite(mark.fraction)) continue;
    const earlier = mark.strokeId && strokes.get(mark.strokeId);
    if (earlier) {
      earlier.text += '\n' + mark.text;
      continue;
    }
    const tick = { ...mark, id: prefix + encode(mark.strokeId ?? mark.id), documentMarkId: mark.id,
      fraction: clamp(mark.fraction), attachmentId: att.id };
    marks.push(tick);
    if (mark.strokeId) strokes.set(mark.strokeId, tick);
  }
  const annotations = att.pdfAnnotations ?? [];
  const pages = annotations.reduce((count, mark) => Number.isInteger(mark.page) ? Math.max(count, mark.page) : count,
    Math.max(1, att.numPages || 0, att.pageImages?.length ?? 0));
  for (const mark of annotations) {
    if (isPdfPointNote(mark) || !Number.isInteger(mark.page) || mark.page < 1) continue;
    const rect = mark.rects?.find(([x, y, w, h]) => [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0);
    if (!rect) continue;
    marks.push({ id: prefix + encode(mark.id), fraction: (mark.page - 1 + clamp(rect[1] + rect[3] / 2)) / pages,
      text: mark.text || mark.comment || '', page: mark.page, color: mark.color, attachmentId: att.id, documentMarkId: mark.id });
  }
  return marks;
}

/** The hierarchy and the reference reader share exactly the same saved block ranges. */
export function documentChapterMarks(att: Attachment): OverviewRulerMark[] {
  if (!isDocumentOutlineCurrent(att)) return [];
  const outline = att.documentOutline!;
  if (validateDocumentChapters(outline.blocks, outline.chapters).length) return [];
  const ranges = documentChapterRanges(outline);
  const depth = Math.min(...ranges.filter(range => range.chapter.enabled !== false).map(range => range.chapter.depth));
  const length = outline.blocks.reduce((size, block, i) => size + block.text.length + (i ? 2 : 0), 0);
  const pages = outline.blocks.reduce((max, block) => Math.max(max, block.page ?? 1), Math.max(1, att.numPages ?? 0));
  const ordinals = new Map<number, number>();
  const totals = new Map<string, number>(), seen = new Map<string, number>();
  for (const block of outline.blocks) totals.set(block.text, (totals.get(block.text) ?? 0) + 1);
  const occurrences = outline.blocks.map(block => {
    const occurrence = seen.get(block.text) ?? 0;
    seen.set(block.text, occurrence + 1);
    return occurrence;
  });
  return ranges.filter(range => range.chapter.enabled !== false).map(range => {
    const { chapter, startBlock } = range;
    const block = outline.blocks[startBlock];
    const ordinal = ordinals.get(chapter.depth) ?? 0;
    ordinals.set(chapter.depth, ordinal + 1);
    const occurrence = occurrences[startBlock];
    return {
      id: `${PREFIX}chapter/${encode(att.id)}/attachment/${encode(chapter.id)}`,
      text: chapter.title, attachmentId: att.id, page: block.page, occurrence,
      fraction: block.page ? (block.page - 1 + (block.y ?? 0)) / pages : (length ? range.start / length : 0),
      chapter: { kind: chapter.depth === depth ? 'chapter' as const : 'section' as const,
        depth: chapter.depth, ordinal, start: range.start, end: range.end, documentChapterId: chapter.id },
      documentAnchor: { blockId: block.nativeBlockId, outlineBlockId: block.id, sourceKey: outline.sourceKey,
        text: block.text, offset: chapter.startOffset ?? 0, page: block.page, y: block.y, occurrence,
        occurrences: totals.get(block.text),
        prefix: outline.blocks[startBlock - 1]?.text.slice(-80), suffix: outline.blocks[startBlock + 1]?.text.slice(0, 80) },
    };
  });
}

/** Conversation fallback for surfaces without mounted text. The question and
 * answer share a continuous reading order independent of attached documents. */
function conversationMarks(data: ThoughtData, highlights: Highlight[]): OverviewRulerMark[] {
  const q = data.question ?? '', a = data.response ?? '';
  const markdown = data.stepKind !== 'frame' && !isRunnableKind(data.stepKind);
  const questionChapters = markdown ? markdownChapterMarks(q, 'question') : [];
  const answerChapters = markdown ? markdownChapterMarks(a, 'response') : [];
  const hasHighlights = highlights.some(mark => !mark.attachmentId && mark.text.trim());
  if (!questionChapters.length && !answerChapters.length && !hasHighlights) return [];
  const question = textSection(q, highlights, undefined, 'question', questionChapters, hasHighlights);
  const answer = textSection(a, highlights, undefined, undefined, answerChapters, hasHighlights);
  const total = question.length + answer.length;
  return [
    ...question.marks.map(mark => ({ ...mark, fraction: mark.fraction * question.length / total })),
    ...answer.marks.map(mark => ({ ...mark, fraction: (question.length + mark.fraction * answer.length) / total })),
  ];
}

export function overviewRulerMarks(data: ThoughtData): OverviewRulerMark[] {
  const existing = cache.get(data);
  if (existing) return existing;
  const highlights = data.highlights ?? [];
  const sections: OverviewRulerMark[][] = [];
  const material = data.stepKind === 'file' || data.stepKind === 'markdown' || data.stepKind === 'link';
  const marks = material ? [] : conversationMarks(data, highlights);
  if (material) {
    const question = textSection(data.question ?? '', highlights, undefined, 'question');
    if (question.marks.length) sections.push(question.marks);
    const primary = data.stepKind === 'file' ? data.response : data.question;
    if (primary) {
      const chapters = data.stepKind === 'file' ? [] : markdownChapterMarks(primary, 'question');
      sections.push(textSection(primary, highlights, undefined, undefined, chapters).marks);
    }
  }
  for (const att of data.attachments ?? []) {
    const source = attachmentText(att);
    if (!source && !isEditableDocument(att) && !att.documentOutline) continue;
    // An explicit (even empty) outline owns this attachment's chapter policy.
    // A stale outline must not fall through to unrelated projection offsets.
    const chapters = att.documentOutline ? documentChapterMarks(att)
      : isMarkdownAttachment(att) ? markdownChapterMarks(source, 'attachment', att.id) : [];
    sections.push([...textSection(source, attachmentHighlights(data, att.id), att.id, undefined, chapters).marks, ...documentMarks(att)]);
  }
  // Materials map each readable document to a span in node order. Conversation
  // attachments use the same document coordinates on a separate reading surface.
  sections.forEach((section, index) => {
    for (const mark of section) marks.push({ ...mark, fraction: (index + mark.fraction) / sections.length });
  });
  marks.sort((a, b) => a.fraction - b.fraction);
  cache.set(data, marks);
  return marks;
}

/** Normalize only the display filter; the saved outline and its ranges stay intact. */
export function overviewChapterLevelFilter(data: Pick<ThoughtData, 'overviewChapterLevels'>): ReadonlySet<number> | undefined {
  if (!Array.isArray(data.overviewChapterLevels)) return;
  const levels = new Set(data.overviewChapterLevels.filter(level => Number.isInteger(level) && level >= 1 && level <= 9));
  return levels.size === 9 ? undefined : levels;
}

/** Visibility never changes reference identity or the text carried by a wire. */
export function visibleOverviewRulerMarks(data: ThoughtData): OverviewRulerMark[] {
  const cached = visibleCache.get(data);
  if (cached) return cached;
  const hiddenChapters = new Set<string>();
  for (const attachment of data.attachments ?? []) {
    for (const chapter of attachment.documentOutline?.chapters ?? []) {
      if (chapter.hidden) hiddenChapters.add(`${PREFIX}chapter/${encode(attachment.id)}/attachment/${encode(chapter.id)}`);
    }
  }
  const levels = overviewChapterLevelFilter(data);
  const marks = data.overviewRulerHidden ? [] : overviewRulerMarks(data).filter(mark =>
    mark.chapter ? !data.overviewChaptersHidden && !hiddenChapters.has(mark.id) && (!levels || levels.has(mark.chapter.depth))
      : !data.overviewHighlightsHidden);
  visibleCache.set(data, marks);
  return marks;
}

/** Read the live source so edits inside a linked chapter reach downstream context. */
export function rulerChapterExcerpt(data: ThoughtData, handle: string): string | undefined {
  if (!isChapterRulerHandle(handle)) return;
  const mark = overviewRulerMarks(data).find(mark => mark.id === handle);
  if (!mark?.chapter) return;
  const attachment = mark.attachmentId && data.attachments?.find(att => att.id === mark.attachmentId);
  if (attachment && mark.chapter.documentChapterId) {
    if (!isDocumentOutlineCurrent(attachment)) return;
    return documentChapterRanges(attachment.documentOutline!).find(range => range.chapter.id === mark.chapter!.documentChapterId)?.text;
  }
  const source = attachment ? attachmentText(attachment) : mark.source === 'question' ? data.question : data.response;
  return source?.slice(mark.chapter.start, mark.chapter.end).trimEnd();
}
