import type { Attachment, Highlight, PdfAnnotation, ThoughtData, ThoughtEdge } from '../types';
import { isRunnableKind } from '../types';
import { documentCopyText, isEditableDocument } from './document-copy';
import { attachmentHighlights, highlightOccurrences, renderedHighlightText, visibleHighlights } from './highlight-match';
import { questionPassages } from './question-passages';
import { isNotebook } from './notebook';
import { isHtmlFile } from './html-file';
import { pdfHighlightRect, pdfInkGroups } from './pdf-mark';
import { carriesContext, chapterReferenceHandle, isChapterRulerHandle, isHighlightRulerHandle, referenceRangeHandle, type ContextReference } from './graph';
import { isToolStep } from './turn-insight';
import { isMarkdownAttachment, markdownChapterMarks, markdownLabel, type RulerChapter } from './ruler-chapters';
import { rulerGeometry } from './canvas-dimensions';
import { hiddenMarks, structureMarks, type SectionTarget } from './structure/ruler';
import { currentStructure, structureRevision } from './structure/model';
import { conversationFile } from './structure/conversation';

export { isChapterRulerHandle, isHighlightRulerHandle } from './graph';
export { rulerGeometry } from './canvas-dimensions';

export interface OverviewRulerMark {
  id: string;
  /** Relative position in the source, used when the passage has no mounted layout. */
  fraction: number;
  text: string;
  source?: Highlight['source'];
  guidanceId?: string;
  color?: string;
  page?: number;
  attachmentId?: string;
  /** Stable ID inside a native document's highlight or chapter index. */
  documentMarkId?: string;
  /** The painted anchor may be shared by several identical PDF layers. */
  pdfAnchorId?: string;
  pdfRect?: PdfAnnotation['rects'][number];
  comment?: string;
  native?: Pick<NonNullable<PdfAnnotation['native']>, 'author'>;
  /** Zero-based among visible occurrences of this passage in its own text. */
  occurrence?: number;
  /** Short locators for repeated passages, taken from the same rendered text as the tick. */
  nearby?: { before: string; after: string };
  htmlAnchor?: Highlight['htmlAnchor'];
  previewAnchor?: Highlight['previewAnchor'];
  codeBlock?: boolean;
  chapter?: RulerChapter;
  section?: SectionTarget;
}

export interface OverviewRulerTick { mark: OverviewRulerMark; left: number; top: number; width: number; members?: OverviewRulerMark[] }

/** Only the visible tick is shared. Member IDs remain the source of truth
 * for connections, including when a resize changes the available slots. */
function packPdfTicks(sorted: OverviewRulerTick[], height: number, groupPages: boolean) {
  // Share one painted tick per attachment page, while preserving every chapter port.
  const pages = new Map<string, OverviewRulerTick>();
  if (groupPages) sorted = sorted.filter(tick => {
    const { mark } = tick;
    if (!mark.page || !mark.section || !mark.chapter) return true;
    const key = mark.attachmentId + '/' + mark.page;
    const existing = pages.get(key);
    if (!existing) { pages.set(key, tick); return true; }
    (existing.members ??= [existing.mark]).push(mark);
    if (existing.mark.chapter!.depth > mark.chapter.depth) existing.mark = mark;
    return false;
  });
  const count = sorted.reduce((n, tick) => n + (tick.mark.pdfRect ? 1 : 0), 0);
  if (count < 2) return sorted;
  const capacity = Math.max(1, Math.floor(height / rulerGeometry.hitHeight) + 1 - (sorted.length - count));
  const dense = count > capacity;
  const buckets = new Map<number, OverviewRulerTick>();
  const output: OverviewRulerTick[] = [];
  for (const tick of sorted) {
    const { mark } = tick;
    if (!mark.pdfRect) { output.push(tick); continue; }
    const [x, y, w, h] = mark.pdfRect;
    const slot = Math.min(capacity - 1, Math.floor(tick.top * capacity / Math.max(height, 1)));
    const match = dense ? buckets.get(slot) : output.find(other => {
      const a = other.mark;
      if (!a.pdfRect || a.attachmentId !== mark.attachmentId || a.page !== mark.page) return false;
      const [u, v, width, line] = a.pdfRect;
      return x < u + width && u < x + w && Math.min(y + h, v + line) - Math.max(y, v) > Math.min(line, h) * .5;
    });
    if (match) {
      (match.members ??= [match.mark]).push(mark);
    } else {
      buckets.set(slot, tick);
      output.push(tick);
    }
  }
  return output;
}
const tickCache = new WeakMap<OverviewRulerMark[], { trackHeight: number; ticks: OverviewRulerTick[] }>();

/** The two sweeps spread a cluster above and below its original location.
 * Roomy passages keep their measured positions. A full rail divides its
 * remaining height evenly while preserving a separate port for each mark. */
export function overviewRulerTicks(marks: OverviewRulerMark[], trackHeight: number,
  measured?: ReadonlyMap<string, number>, groupPages = true): OverviewRulerTick[] {
  const previous = groupPages && !measured?.size ? tickCache.get(marks) : undefined;
  if (previous?.trackHeight === trackHeight) return previous.ticks;
  const sorted = marks.map(mark => ({ mark, left: 0, width: rulerGeometry.tickWidth,
    top: measured?.get(mark.id) ?? mark.fraction * trackHeight })).sort((a, b) => a.top - b.top);
  const ticks = packPdfTicks(sorted, trackHeight, groupPages);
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
  if (groupPages && !measured?.size) tickCache.set(marks, { trackHeight, ticks });
  return ticks;
}

const PREFIX = 'ruler/';
const cache = new WeakMap<ThoughtData, OverviewRulerMark[]>();
const encode = encodeURIComponent;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function isOverviewRulerHandle(id: string | null | undefined): boolean {
  return isChapterRulerHandle(id) || isHighlightRulerHandle(id);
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
  chapters: OverviewRulerMark[] = [], measureUnmarked = false, literal = false) {
  const applicable = highlights.filter(mark => mark.source === turn && mark.text.trim() && (!mark.attachmentId || mark.attachmentId === attachmentId));
  const result = [...chapters];
  // The extracted copy may drop headers, slide content or the entire article.
  // Anchor original-page gestures to the page that was actually selected.
  for (const mark of applicable) {
    const anchor = mark.htmlAnchor ?? mark.previewAnchor;
    if (!anchor || !Number.isFinite(anchor.fraction)) continue;
    result.push({ id: `${PREFIX}text/${encode(attachmentId ?? '')}/${encode(mark.id)}/0`, text: mark.text,
      fraction: clamp(anchor.fraction), htmlAnchor: mark.htmlAnchor, previewAnchor: mark.previewAnchor,
      page: anchor.page, occurrence: anchor.occurrence,
      attachmentId, codeBlock: mark.codeBlock });
  }
  if ((!applicable.some(mark => !mark.htmlAnchor && !mark.previewAnchor) && !measureUnmarked) || !source.trim()) return { length: source.length, marks: result };
  const rendered = literal ? { text: source.replace(/\s+/g, ' ').trim(), codeBlocks: [] } : renderedHighlightText(source);
  for (const mark of applicable) {
    if (mark.htmlAnchor || mark.previewAnchor) continue;
    const needle = mark.text.replace(/\s+/g, ' ').trim();
    let handleIndex = 0;
    for (const { index, occurrence } of highlightOccurrences(rendered, needle, mark.codeBlock)) {
      const end = index + needle.length;
      const repeated = occurrence > 0 || rendered.text.indexOf(needle, end) !== -1;
      result.push({
        id: `${PREFIX}text/${encode(attachmentId ?? '')}/${encode(mark.id)}/${handleIndex++}`,
        fraction: (index + needle.length / 2) / rendered.text.length, text: mark.text, source: mark.source, guidanceId: mark.guidanceId, attachmentId, occurrence,
        ...(repeated && { nearby: { before: rendered.text.slice(Math.max(0, index - 24), index), after: rendered.text.slice(end, end + 24) } }),
      });
    }
  }
  return { length: rendered.text.length, marks: result };
}

function attachmentText(attachment: Attachment): string {
  if (isEditableDocument(attachment)) return documentCopyText(attachment);
  if (attachment.type.startsWith('image/') || isHtmlFile(attachment) || isNotebook(attachment)) return attachment.extractedText ?? '';
  return attachment.content ?? '';
}

// Live highlight overlays clone the attachment but keep the saved chapter index.
const chapterCache = new WeakMap<NonNullable<Attachment['docxChapters']>,
  { id: string; source: string; imported: boolean; marks: OverviewRulerMark[] }>();

/** DOCX import produces Markdown, while native revisions have plain text.
 * Resolve each boundary in the actual saved model copy. XML offsets and page
 * fractions are never valid offsets into either projection. */
function docxChapterMarks(att: Attachment, source: string): OverviewRulerMark[] {
  const headings = att.docxChapters;
  if (!headings?.length) return [];
  const imported = att.editedText === undefined;
  const cached = chapterCache.get(headings);
  if (cached && cached.id === att.id && cached.source === source && cached.imported === imported) return cached.marks;
  const positions = new Map<string, number[]>(), totals = new Map<string, number>();
  let topDepth = 9;
  for (const heading of headings) {
    totals.set(heading.text, (totals.get(heading.text) ?? 0) + 1);
    topDepth = Math.min(topDepth, heading.depth);
  }
  for (const line of source.matchAll(/[^\n]+/g)) {
    const raw = line[0].replace(/\s+/g, ' ').trim();
    const plain = imported ? raw.replace(/^#{1,6} /, '') : raw;
    const title = plain !== raw && !totals.has(plain) ? markdownLabel(raw) : plain;
    if (!totals.has(title)) continue;
    if (!positions.has(title)) positions.set(title, []);
    positions.get(title)!.push(line.index!);
  }
  const stack: RulerChapter[] = [], ordinals = Array<number>(10).fill(0);
  const occurrences = new Map<string, number>();
  const marks = headings.map(({ id, depth, text, fraction }) => {
    const matches = positions.get(text);
    const occurrence = occurrences.get(text) ?? 0;
    occurrences.set(text, occurrence + 1);
    const start = matches && matches.length === totals.get(text) ? matches[occurrence] : -1;
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop()!.end = start;
    const chapter: RulerChapter = { kind: depth === topDepth ? 'chapter' : 'section', depth,
      ordinal: ordinals[depth]++, start, end: source.length };
    stack.push(chapter);
    return { id: `${PREFIX}chapter/${encode(att.id)}/attachment/${encode(id)}`, chapter, text, fraction, occurrence,
      attachmentId: att.id, documentMarkId: id };
  });
  chapterCache.set(headings, { id: att.id, source, imported, marks });
  return marks;
}

export function nativeDocumentMarks(att: Pick<Attachment, 'id' | 'documentHighlights'>): OverviewRulerMark[] {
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
  return marks;
}

function documentMarks(att: Attachment): OverviewRulerMark[] {
  const marks = nativeDocumentMarks(att);
  const prefix = `${PREFIX}mark/${encode(att.id)}/`;
  const annotations = att.pdfAnnotations ?? [];
  const pages = annotations.reduce((count, mark) => Number.isInteger(mark.page) ? Math.max(count, mark.page) : count,
    Math.max(1, att.numPages || 0, att.pageImages?.length ?? 0));
  const anchors = new Map<string, string>();
  for (const group of pdfInkGroups(annotations)) {
    for (const item of group) anchors.set(item.id, group[0].id);
  }
  for (const mark of annotations) {
    const rect = pdfHighlightRect(mark);
    if (!rect) continue;
    marks.push({ id: prefix + encode(mark.id), fraction: (mark.page - 1 + clamp(rect[1] + rect[3] / 2)) / pages,
      pdfAnchorId: anchors.get(mark.id), pdfRect: rect, comment: mark.comment, native: mark.native?.author ? { author: mark.native.author } : undefined,
      text: mark.text || mark.comment || '', page: mark.page, color: mark.color, attachmentId: att.id, documentMarkId: mark.id });
  }
  return marks;
}

/** Conversation fallback for surfaces without mounted text. The question and
 * answer share a continuous reading order independent of attached documents. */
function conversationMarks(data: ThoughtData, highlights: Highlight[]): OverviewRulerMark[] {
  const passages = questionPassages(data);
  const a = data.response ?? '';
  const markdown = data.stepKind !== 'frame' && !isRunnableKind(data.stepKind);
  // Existing chapter handles and excerpts point into the canonical source,
  // including manual instructions split out for independent text marks.
  const file = markdown && data.conversationStructure ? conversationFile(data) : undefined;
  const custom = file?.readingStructure ? structureMarks(file) : undefined;
  const questionChapters = custom?.filter(mark => mark.source) ?? (markdown ? markdownChapterMarks(data.question ?? '', 'question') : []);
  const answerChapters = custom?.filter(mark => !mark.source) ?? (markdown ? markdownChapterMarks(a, 'response') : []);
  const hasHighlights = highlights.some(mark => !mark.attachmentId && mark.text.trim());
  if (!questionChapters.length && !answerChapters.length && !hasHighlights) return [];
  let start = 0;
  const sections = passages.map(({ text, guidanceId }) => {
    const end = start + text.length;
    const chapters = passages.length === 1 ? questionChapters : questionChapters
      .filter(mark => mark.chapter!.start >= start && mark.chapter!.start < end)
      .map(mark => ({ ...mark, fraction: (mark.chapter!.start - start) / text.length }));
    start = end + 2;
    return textSection(text, highlights.filter(mark => mark.guidanceId === guidanceId), undefined, 'question', chapters, hasHighlights, isRunnableKind(data.stepKind));
  });
  sections.push(textSection(a, highlights, undefined, undefined, answerChapters, hasHighlights));
  const total = sections.reduce((sum, section) => sum + section.length, 0);
  let offset = 0;
  return sections.flatMap(section => {
    const marks = section.marks.map(mark => ({ ...mark, fraction: (offset + mark.fraction * section.length) / total }));
    offset += section.length;
    return marks;
  });
}

export function overviewRulerMarks(data: ThoughtData): OverviewRulerMark[] {
  const existing = cache.get(data);
  if (existing) return existing;
  const highlights = visibleHighlights(data);
  const sections: OverviewRulerMark[][] = [];
  const material = data.stepKind === 'file' || data.stepKind === 'markdown' || data.stepKind === 'link';
  const marks = material ? [] : conversationMarks(data, highlights);
  if (material) {
    const question = textSection(data.question ?? '', highlights, undefined, 'question');
    if (question.marks.length) sections.push(question.marks);
    const primary = (data.stepKind === 'file' ? data.response : data.question) ?? '';
    if (primary || data.linkSnapshotHtml) {
      const file = data.conversationStructure && data.stepKind !== 'file' ? conversationFile(data) : undefined;
      const chapters = data.stepKind === 'file' ? [] : file?.readingStructure ? structureMarks(file) : markdownChapterMarks(primary, 'question');
      sections.push(textSection(primary, highlights, undefined, undefined, chapters, false, data.stepKind === 'link' && !data.linkSnapshotHtml).marks);
    }
  }
  for (const att of data.attachments ?? []) {
    const source = attachmentText(att);
    if (!source && !att.readingStructure && !isEditableDocument(att) && !highlights.some(mark => mark.attachmentId === att.id && (mark.htmlAnchor || mark.previewAnchor))) continue;
    const chapters = att.readingStructure ? structureMarks(att)
      : isMarkdownAttachment(att) ? markdownChapterMarks(source, 'attachment', att.id) : docxChapterMarks(att, source);
    const passages = attachmentHighlights(data, att.id).filter(mark => !mark.previewAnchor || mark.previewAnchor.revision === structureRevision(att));
    sections.push([...textSection(source, passages, att.id, undefined, chapters).marks, ...documentMarks(att)]);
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

const filtered = new WeakMap<ThoughtData, { visible: OverviewRulerMark[]; hidden: Set<string> }>();
const emptyDisplay = { visible: [] as OverviewRulerMark[], hidden: new Set<string>() };
export function rulerDisplay(data: ThoughtData) {
  const saved = filtered.get(data);
  if (saved) return saved;
  const all = overviewRulerMarks(data);
  if (!all.length) return emptyDisplay;
  const hidden = hiddenMarks(data, all);
  const result = { hidden, visible: hidden.size ? all.filter(mark => !hidden.has(mark.id)) : all };
  filtered.set(data, result);
  return result;
}

/** Resolve the actual passage on the active version. */
export function linkedHighlight(data: ThoughtData, edge: ThoughtEdge): OverviewRulerMark | undefined {
  const selected = edge.data?.highlightHandle ?? edge.sourceHandle;
  // An explicit side question addresses this one passage even when automatic
  // highlighting of the source turn is off. Do not enable its other marks.
  const explicitPassage = edge.data?.sideDock === 'root' && !edge.data.sidePlain;
  if (data.archived || (!explicitPassage && data.highlightMode !== 'tag' && data.highlightMode !== 'filter')
    || !isHighlightRulerHandle(selected) || !carriesContext(edge) || chapterReferenceHandle(edge)) return;
  const handle = resolveRulerHandle(data, selected);
  if (!handle) return;
  return overviewRulerMarks(data).find(mark => mark.id === handle && mark.text.trim());
}

/** Read the live source so edits inside a linked chapter reach downstream context. */
export function rulerChapterExcerpt(data: ThoughtData, handle: string): string | undefined {
  if (!isChapterRulerHandle(handle)) return;
  const mark = overviewRulerMarks(data).find(mark => mark.id === handle);
  if (!mark?.chapter || mark.chapter.start < 0 || mark.chapter.end <= mark.chapter.start) return;
  const attachment = mark.attachmentId && data.attachments?.find(att => att.id === mark.attachmentId);
  if (mark.section) {
    const body = currentStructure(attachment || conversationFile(data))?.body;
    if (!body) return;
    if (mark.section.ranges) return mark.section.ranges.map(part => body.slice(part.start, part.end).trimEnd()).join('\n');
    return body.slice(mark.chapter.start, mark.chapter.end).trimEnd();
  }
  const source = attachment ? attachmentText(attachment) : mark.source === 'question' ? data.question : data.response;
  return source?.slice(mark.chapter.start, mark.chapter.end).trimEnd();
}

/** Material inputs expose just the selected text, never nearby sentences,
 * a branch instruction, or a file grant. Keep a stale selection empty. */
export function referenceExcerpt(
  ref: ContextReference,
  excludedAttachmentIds?: ReadonlySet<string>,
  explicitContextOnly = false,
  includedAttachmentIds?: ReadonlySet<string>,
): string | undefined {
  const { source: { data }, edge } = ref;
  const handle = ref.rangeHandle ?? referenceRangeHandle(edge);
  if (!handle || data.archived || !carriesContext(edge)) return;
  const mark = isChapterRulerHandle(handle)
    ? overviewRulerMarks(data).find(item => item.id === handle)
    : linkedHighlight(data, edge);
  if (!mark) return;
  if (mark.attachmentId) {
    const file = data.attachments?.find(item => item.id === mark.attachmentId);
    if (!file || excludedAttachmentIds?.has(file.id) || (explicitContextOnly && isToolStep(file))) return;
    const hidden = data.excludedAttachmentIds?.includes(file.id) || (!excludedAttachmentIds && ref.rangeAttachments?.excluded.has(file.id));
    const included = includedAttachmentIds ?? ref.rangeAttachments?.included;
    if (hidden && (!included?.has(file.id) || isToolStep(file))) return;
  }
  return mark.chapter ? rulerChapterExcerpt(data, handle) : mark.text;
}
