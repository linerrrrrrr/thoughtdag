import type { Attachment } from '../../types';
import { hasNativeDocxSource, isDocxDocument } from '../document-copy';
import { isMarkdownAttachment } from '../ruler-chapters';
import { isHtmlFile } from '../html-file';
import { isNotebook } from '../notebook';

export interface Passage { start: number; end: number }

export interface Section {
  id: string;
  title: string;
  /** Optional display text only. Duplicate labels never identify a passage. */
  rulerLabel?: string;
  depth: number;
  /** End is exclusive. Omit it to follow the next peer or ancestor. */
  start: number;
  end?: number;
  /** Only present when carving an independent chapter has split the original. */
  ranges?: Passage[];
  /** Explicit owner for shared starts and manually reassigned subtrees. */
  parentId?: string;
  swatch?: number;
  source: 'file' | 'manual' | 'ai';
  confidence?: number;
  disabled?: boolean;
  hidden?: boolean;
}

export const rulerLabelPattern = /^[A-Za-z0-9]+$/;

export function rulerLabel(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim().normalize('NFKC')
    : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  return rulerLabelPattern.test(text) ? text : undefined;
}

export interface PaperLine {
  start: number;
  /** DOCX projections can skip source text that has no printed counterpart. */
  end?: number;
  page: number;
  y: number;
  /** Normalized coordinates in the PDF viewport, when the original is available. */
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  /** Alternating UTF-16 offsets and normalized x positions of PDF text runs. */
  stops?: number[];
  continues?: boolean;
}

export interface Structure {
  version: 1;
  revision: string;
  body: string;
  lines?: PaperLine[];
  pageRatios?: number[];
  sections: Section[];
}

export interface RulerOptions {
  hidden?: boolean;
  noHeadings?: boolean;
  noChapters?: boolean;
  noSections?: boolean;
  noHighlights?: boolean;
  excludedDepths?: number[];
}

export const levels = Array.from({ length: 9 }, (_, i) => i + 1);

export function canStructure(file: Attachment) {
  if (file.opaqueFile) return false;
  return file.type === 'application/pdf' || isDocxDocument(file) || isMarkdownAttachment(file)
    || isHtmlFile(file) || file.type.startsWith('text/') || !!file.editedText || !!file.extractedText;
}

export function readingCopy(file: Attachment) {
  if (file.editedText !== undefined) return file.editedText;
  if (isHtmlFile(file) || isNotebook(file) || file.type.startsWith('image/')) return file.extractedText ?? '';
  if (file.type.startsWith('text/') || isMarkdownAttachment(file)) return file.content;
  return file.extractedText ?? '';
}

const revisions = new WeakMap<Attachment, string>();
/** A change detector for local drafts. Names, highlights, visibility and annotations do not edit the body. */
export function structureRevision(file: Attachment) {
  const cached = revisions.get(file);
  if (cached) return cached;
  // The same original PDF may move from inline bytes to the vault while the reader is open.
  if (file.type === 'application/pdf' && (file.content || file.contentInVault || file.pdfFileContent || file.pdfFileRevision)) {
    const result = ['pdf', file.contentVaultId ?? file.id, file.nodeFileRevision ?? file.size].join('|');
    revisions.set(file, result);
    return result;
  }
  const text = readingCopy(file);
  const revision = file.editedDocxRevision ?? file.nodeFileRevision ?? '';
  let hash = 5381;
  const inputs = [text];
  if (file.editedDocxContent && !revision) inputs.push(file.editedDocxContent);
  // Original packages without an extracted copy can move into the vault during the first read.
  // Their immutable blob identity survives that move, unlike the inline base64 field.
  else if (!text && !revision && hasNativeDocxSource(file)) inputs.push(file.contentVaultId ?? file.id, String(file.size));
  else if (!text && !revision && !file.contentInVault) inputs.push(file.content || '');
  for (const input of inputs) {
    for (let i = 0; i < input.length; i++) hash = (Math.imul(hash, 33) + input.charCodeAt(i)) >>> 0;
  }
  const result = [file.type, revision, isMarkdownAttachment(file), text.length, hash].join('|');
  revisions.set(file, result);
  return result;
}

export function currentStructure(file: Attachment) {
  const index = file.readingStructure;
  if (index?.version === 1 && index.revision === structureRevision(file)
    && Array.isArray(index.sections) && typeof index.body === 'string') return index;
}

export function ordered(sections: readonly Section[]) {
  return [...sections].sort((a, b) => a.start - b.start || a.depth - b.depth);
}

/** Automatic ends stop at the next peer or ancestor, or an earlier explicit parent end. */
export function spans(index: Structure) {
  const result = new Map<string, number>();
  const next: number[] = Array(10).fill(index.body.length);
  const sections = ordered(index.sections);
  for (let i = sections.length - 1; i >= 0; i--) {
    const entry = sections[i];
    result.set(entry.id, entry.end ?? next[entry.depth]);
    if (!entry.disabled) next.fill(entry.start, entry.depth);
  }
  const parents: Section[] = [];
  for (const entry of sections) {
    if (entry.disabled) continue;
    while (parents.length && parents.at(-1)!.depth >= entry.depth) parents.pop();
    const parent = parents.at(-1);
    if (parent && entry.end === undefined) {
      result.set(entry.id, Math.min(result.get(parent.id)!, result.get(entry.id)!));
    }
    parents.push(entry);
  }
  return result;
}

function characterBoundary(body: string, n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= body.length && !/[\uDC00-\uDFFF]/.test(body.charAt(n));
}

export function structureProblem(index: Structure) {
  const ids = new Set<string>(), starts = new Set<number>();
  const ends = spans(index);
  const intervals: (Passage & { section: Section })[] = [];
  for (const entry of ordered(index.sections)) {
    if (!entry.title.trim() || !levels.includes(entry.depth)) return 'structure.invalidTitle';
    if (!entry.id || ids.has(entry.id) || (starts.has(entry.start) && !entry.parentId)) return 'structure.repeatedStart';
    ids.add(entry.id);
    starts.add(entry.start);
    const end = ends.get(entry.id)!;
    if (!characterBoundary(index.body, entry.start) || !characterBoundary(index.body, end)
      || end <= entry.start || !index.body.slice(entry.start, end).trim()) return 'structure.invalidRange';
    const ranges = entry.ranges ?? [{ start: entry.start, end }];
    if (!Array.isArray(ranges) || ranges[0]?.start !== entry.start || ranges.at(-1)?.end !== end) return 'structure.invalidRange';
    let previous = -1;
    for (const range of ranges) {
      if (!range || range.start < previous || range.start >= range.end || !characterBoundary(index.body, range.start)
        || !characterBoundary(index.body, range.end)) return 'structure.invalidRange';
      if (!entry.disabled) intervals.push({ ...range, section: entry });
      previous = range.end;
    }
  }
  const stack: typeof intervals = [];
  for (const range of intervals.sort((a, b) => a.start - b.start || a.section.depth - b.section.depth)) {
    while (stack.length && stack.at(-1)!.end <= range.start) stack.pop();
    const parent = stack.at(-1);
    if (parent && (parent.section.depth >= range.section.depth || parent.end < range.end)) return 'structure.overlap';
    if (range.section.parentId && range.section.parentId !== parent?.section.id) return 'structure.overlap';
    stack.push(range);
  }
}

export function lineAt<T extends { start: number }>(lines: readonly T[], position: number) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].start <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function paragraphs(body: string) {
  const rows: { start: number; text: string }[] = [];
  for (const match of body.matchAll(/[^\r\n]+/gu)) {
    const text = match[0].trim();
    if (text) rows.push({ start: match.index + match[0].indexOf(text), text });
  }
  return rows;
}

/** Stable source addresses are character offsets, never substrings generated by a model. */
export function boundaries(text: string) {
  const points = new Set([0]);
  for (const match of text.matchAll(/(?:[。！？；…]+|[.!?;]+(?=\s))["'”’»）】)]*\s*/gu)) {
    const offset = match.index + match[0].length;
    if (offset < text.length) points.add(offset);
  }
  return [...points];
}

/** Preserve a manually marked range after edits only when both ends still identify a unique passage. */
export function relocate(previous: Structure, current: Structure) {
  const rows = paragraphs(previous.body);
  const candidates = new Map<string, number | null>();
  for (const row of paragraphs(current.body)) candidates.set(row.text, candidates.has(row.text) ? null : row.start);
  const point = (at: number) => {
    if (at === previous.body.length) return current.body.length;
    const old = rows[lineAt(rows, at)];
    const target = old && candidates.get(old.text);
    if (target != null && at - old.start <= old.text.length) return target + at - old.start;
  };
  const resolved: Section[] = [];
  for (const row of previous.sections) {
    const start = point(row.start);
    const end = row.end === undefined ? undefined : point(row.end);
    if (start === undefined || (row.end !== undefined && end === undefined)) return;
    const ranges: Passage[] = [];
    for (const range of row.ranges ?? []) {
      const left = point(range.start), right = point(range.end);
      if (left === undefined || right === undefined) return;
      ranges.push({ start: left, end: right });
    }
    resolved.push({ ...row, start, end, ...(ranges.length && { ranges }) });
  }
  const next = { ...current, sections: ordered(resolved) };
  if (!structureProblem(next)) return next;
}
