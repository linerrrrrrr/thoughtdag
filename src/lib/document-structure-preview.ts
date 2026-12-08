import type { DocumentChapter, DocumentOutline } from './document-outline';

export interface DocumentStructurePreviewOptions {
  /** Unicode characters on each side of a structure anchor; zero shows only structure. */
  contextChars: number;
  /** Omit to show every depth. An empty list deliberately shows no structure. */
  depths?: readonly number[];
  /** Absolute UTF-16 offsets in outlineText(), with an exclusive end. */
  range?: { start: number; end: number };
}

export interface DocumentStructurePreviewAnchor {
  kind: 'structure';
  chapter: DocumentChapter;
  chapterId: string;
  title: string;
  depth: number;
  source: DocumentChapter['source'];
  enabled: boolean;
  hidden: boolean;
  blockId: string;
  blockIndex: number;
  page?: number;
  start: number;
  /** End of a matching source heading; equals start for a generated or renamed label. */
  end: number;
}

export type DocumentStructurePreviewItem = DocumentStructurePreviewAnchor
  | { kind: 'text'; start: number; end: number; text: string }
  | { kind: 'gap'; start: number; end: number; characters: number };

export interface DocumentStructurePreview {
  start: number;
  end: number;
  contextChars: number;
  totalCharacters: number;
  /** Source characters shown in text snippets, excluding structure labels. */
  shownCharacters: number;
  items: DocumentStructurePreviewItem[];
}

interface Interval { start: number; end: number }
// Optional anchor metadata can be consumed without changing the persisted core schema.
type PositionedChapter = DocumentChapter & { startOffset?: number; kind?: 'heading' | 'logical' };

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const splitsCharacter = (text: string, at: number) => at > 0 && at < text.length
  && isHighSurrogate(text.charCodeAt(at - 1)) && isLowSurrogate(text.charCodeAt(at));

function characterCount(text: string, start: number, end: number): number {
  let count = 0;
  for (let at = start; at < end; count++) at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  return count;
}

function contextStart(text: string, at: number, count: number, minimum: number): number {
  for (let left = count; left > 0 && at > minimum; left--) {
    at--;
    if (at > minimum && isLowSurrogate(text.charCodeAt(at)) && isHighSurrogate(text.charCodeAt(at - 1))) at--;
  }
  return at;
}

function contextEnd(text: string, at: number, count: number, maximum: number): number {
  for (let left = count; left > 0 && at < maximum; left--) at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  return Math.min(at, maximum);
}

function headingLabel(text: string): string {
  return text.normalize('NFKC')
    .replace(/^\s{0,3}#{1,6}\s+/u, '')
    .replace(/\s+#+\s*$/u, '')
    .replace(/\n\s*(?:={3,}|-{3,})\s*$/u, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*_`~]/gu, '')
    .replace(/\s+/gu, ' ').trim();
}

/** A display projection only: chapter boundaries and reference text remain untouched. */
export function documentStructurePreview(
  outline: Pick<DocumentOutline, 'blocks' | 'chapters'>,
  options: DocumentStructurePreviewOptions,
): DocumentStructurePreview {
  const offsets: number[] = [];
  const positions = new Map<string, number>();
  let length = 0;
  outline.blocks.forEach((block, index) => {
    offsets.push(length);
    positions.set(block.id, index);
    length += block.text.length + (index + 1 < outline.blocks.length ? 2 : 0);
  });
  const text = outline.blocks.map(block => block.text).join('\n\n');
  const clamp = (value: number, fallback: number) => Number.isFinite(value)
    ? Math.max(0, Math.min(length, Math.trunc(value))) : fallback;
  let start = clamp(options.range?.start ?? 0, 0);
  let end = Math.max(start, clamp(options.range?.end ?? length, length));
  if (splitsCharacter(text, start)) start++;
  if (splitsCharacter(text, end)) end--;
  end = Math.max(start, end);
  const contextChars = Number.isFinite(options.contextChars) ? Math.max(0, Math.floor(options.contextChars)) : 0;
  const result: DocumentStructurePreview = { start, end, contextChars,
    totalCharacters: characterCount(text, start, end), shownCharacters: 0, items: [] };
  if (start >= end || options.depths?.length === 0) return result;

  const depths = options.depths && new Set(options.depths);
  const anchors = outline.chapters.flatMap(chapter => {
    const blockIndex = positions.get(chapter.startBlockId);
    if (blockIndex === undefined) return [];
    const block = outline.blocks[blockIndex];
    const offset = (chapter as PositionedChapter).startOffset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > block.text.length) return [];
    const at = offsets[blockIndex] + offset;
    if (splitsCharacter(text, at)) return [];
    return [{ chapter, blockIndex, at }];
  }).sort((a, b) => a.at - b.at || a.chapter.depth - b.chapter.depth);
  const nextStarts: number[] = [];
  for (let index = anchors.length - 1; index >= 0; index--) {
    const next = anchors[index + 1];
    nextStarts[index] = !next ? length : next.at > anchors[index].at ? next.at : nextStarts[index + 1];
  }

  const structures: DocumentStructurePreviewAnchor[] = [];
  for (const [index, anchor] of anchors.entries()) {
    const { chapter, blockIndex, at } = anchor;
    if (at < start || at >= end || depths && !depths.has(chapter.depth)) continue;
    const block = outline.blocks[blockIndex];
    let headingEnd = at;
    const label = headingLabel(chapter.title);
    // A title may wrap over three source blocks. Match complete source text,
    // never a paragraph prefix that merely resembles a generated summary.
    if (label && (chapter as PositionedChapter).kind !== 'logical') {
      const nextAnchor = nextStarts[index];
      for (let last = blockIndex; last < Math.min(blockIndex + 3, outline.blocks.length); last++) {
        const candidate = outline.blocks[last];
        const candidateEnd = offsets[last] + candidate.text.length;
        if (candidate.page !== block.page || offsets[last] >= nextAnchor || candidateEnd > nextAnchor || candidateEnd > end) break;
        if (headingLabel(text.slice(at, candidateEnd)) === label) {
          headingEnd = candidateEnd;
          break;
        }
      }
    }
    structures.push({ kind: 'structure', chapter, chapterId: chapter.id, title: chapter.title,
      depth: chapter.depth, source: chapter.source, enabled: chapter.enabled !== false, hidden: !!chapter.hidden,
      blockId: block.id, blockIndex, ...(block.page !== undefined && { page: block.page }), start: at, end: headingEnd });
  }
  if (!structures.length) return result;
  if (!contextChars) { result.items = structures; return result; }

  const windows: Interval[] = [];
  for (const anchor of structures) {
    const before = contextStart(text, anchor.start, contextChars, start);
    const after = contextEnd(text, anchor.end, contextChars, end);
    if (before < anchor.start) windows.push({ start: before, end: anchor.start });
    if (anchor.end < after) windows.push({ start: anchor.end, end: after });
  }
  windows.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const window of windows) {
    const previous = merged.at(-1);
    if (previous && window.start <= previous.end) previous.end = Math.max(previous.end, window.end);
    else merged.push({ ...window });
  }

  let windowIndex = 0;
  const append = (kind: 'text' | 'gap', from: number, to: number) => {
    if (from >= to) return;
    const content = text.slice(from, to);
    if (!content.trim()) return;
    const characters = characterCount(text, from, to);
    if (kind === 'text') {
      result.items.push({ kind, start: from, end: to, text: content });
      result.shownCharacters += characters;
    } else result.items.push({ kind, start: from, end: to, characters });
  };
  const appendRegion = (from: number, to: number) => {
    let cursor = from;
    while (cursor < to) {
      while (merged[windowIndex] && merged[windowIndex].end <= cursor) windowIndex++;
      const window = merged[windowIndex];
      if (!window || window.start >= to) { append('gap', cursor, to); break; }
      if (cursor < window.start) { append('gap', cursor, window.start); cursor = window.start; }
      const visibleEnd = Math.min(to, window.end);
      append('text', cursor, visibleEnd);
      cursor = visibleEnd;
    }
  };
  let cursor = start;
  for (const anchor of structures) {
    appendRegion(cursor, anchor.start);
    result.items.push(anchor);
    cursor = Math.max(cursor, anchor.end);
  }
  appendRegion(cursor, end);
  return result;
}
