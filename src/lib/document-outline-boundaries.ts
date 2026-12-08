import type { DocumentOutlineBlock } from './document-outline';

export interface DocumentOutlineBoundary {
  /** A request-local ID. Persist the mapped block and offset, never this ID. */
  id: string;
  blockId: string;
  /** UTF-16 offset in the original, unchanged source block. */
  offset: number;
}

export interface DocumentOutlineTextWindow {
  blockId: string;
  startOffset: number;
  endOffset: number;
  /** The exact source slice; windows partition each block without gaps. */
  text: string;
  page?: number;
  headingLevel?: number;
  boundaries: DocumentOutlineBoundary[];
}

const high = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const low = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
const splitPair = (text: string, at: number) => at > 0 && at < text.length
  && high(text.charCodeAt(at - 1)) && low(text.charCodeAt(at));
const whitespace = (character: string) => /\s/u.test(character);
const closers = new Set(['"', "'", '”', '’', '」', '』', '》', '）', ')', '】', ']']);

function skipSpace(text: string, start: number): number {
  let at = start;
  while (at < text.length && whitespace(text[at])) at++;
  return at;
}

/** Keep punctuation boundaries available to the model. Long unpunctuated
 * passages also get deterministic word/code-point boundaries, so one saved
 * paragraph does not become one indivisible reference or one oversized call. */
function blockOffsets(text: string): number[] {
  if (!text.trim()) return [];
  const natural = new Set<number>([0]);
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    const strong = /[。！？；\n\r!?;]/u.test(character);
    const weak = /[，、：,:.]/u.test(character);
    if (!strong && !weak) continue;
    // Decimal numbers and time notation are not sentence/clause boundaries.
    if (/[.,:]/u.test(character) && /\d/u.test(text[at - 1] ?? '') && /\d/u.test(text[at + 1] ?? '')) continue;
    if (character === ':' && text[at + 1] === '/') continue;
    let after = at + 1;
    while (closers.has(text[after])) after++;
    // A period inside a URL, identifier or file name is not a sentence end.
    if (character === '.' && after < text.length && !whitespace(text[after])) continue;
    after = skipSpace(text, after);
    if (after < text.length) natural.add(after);
  }
  const points = [...natural].sort((a, b) => a - b);
  const result: number[] = [];
  for (let index = 0; index < points.length; index++) {
    let at = points[index];
    const end = points[index + 1] ?? text.length;
    result.push(at);
    while (end - at > 320) {
      const target = at + 240;
      let next = target;
      // Prefer the nearby end of a word. For unspaced scripts or a long token,
      // a complete Unicode code point remains an exact, reviewable boundary.
      while (next > at + 160 && !whitespace(text[next - 1])) next--;
      if (next <= at + 160) {
        next = target;
        while (next < Math.min(at + 320, end) && !whitespace(text[next])) next++;
        if (next >= Math.min(at + 320, end)) next = target;
      }
      if (splitPair(text, next)) next--;
      next = skipSpace(text, next);
      if (next >= end || next <= at) break;
      result.push(next);
      at = next;
    }
  }
  return result;
}

/** Passing one block is supported by manual boundary pickers. IDs are local to
 * this exact list; blockId and offset are the durable source coordinates. */
export function documentOutlineBoundaries(blocks: readonly DocumentOutlineBlock[]): DocumentOutlineBoundary[] {
  return blocks.flatMap((block, index) => blockOffsets(block.text).map(offset => ({
    id: `b${index.toString(36)}:${offset.toString(36)}`, blockId: block.id, offset,
  })));
}

/** Split a window without cutting a surrogate pair. Prefer a known boundary;
 * no boundary is added merely because a transport window needs to split. */
export function splitDocumentOutlineWindow(
  window: DocumentOutlineTextWindow, maximumCharacters: number,
): [DocumentOutlineTextWindow, DocumentOutlineTextWindow] | undefined {
  if (window.text.length <= maximumCharacters) return;
  let end = window.startOffset + Math.max(1, Math.floor(maximumCharacters));
  const natural = window.boundaries.filter(boundary => boundary.offset > window.startOffset && boundary.offset <= end).at(-1);
  if (natural) end = natural.offset;
  else if (splitPair(window.text, end - window.startOffset)) end--;
  if (end <= window.startOffset || end >= window.endOffset) return;
  const left = { ...window, endOffset: end, text: window.text.slice(0, end - window.startOffset),
    boundaries: window.boundaries.filter(boundary => boundary.offset < end) };
  const right = { ...window, startOffset: end, text: window.text.slice(end - window.startOffset),
    headingLevel: undefined, boundaries: window.boundaries.filter(boundary => boundary.offset >= end) };
  return [left, right];
}

/** The saved block list and its IDs are never rewritten. Every character and
 * every offered boundary belongs to exactly one target window. */
export function documentOutlineTextWindows(
  blocks: readonly DocumentOutlineBlock[], maximumCharacters = 6_000,
): DocumentOutlineTextWindow[] {
  if (!Number.isSafeInteger(maximumCharacters) || maximumCharacters < 2) throw new RangeError('Invalid window size');
  const boundaries = documentOutlineBoundaries(blocks);
  const byBlock = new Map<string, DocumentOutlineBoundary[]>();
  for (const boundary of boundaries) {
    const list = byBlock.get(boundary.blockId) ?? [];
    list.push(boundary);
    byBlock.set(boundary.blockId, list);
  }
  const result: DocumentOutlineTextWindow[] = [];
  for (const block of blocks) {
    if (!block.text.trim()) continue;
    let window: DocumentOutlineTextWindow = { blockId: block.id, startOffset: 0, endOffset: block.text.length,
      text: block.text, page: block.page, headingLevel: block.headingLevel, boundaries: byBlock.get(block.id) ?? [] };
    while (window.text.length > maximumCharacters) {
      const parts = splitDocumentOutlineWindow(window, maximumCharacters);
      if (!parts) throw new RangeError('Unsplit source window');
      result.push(parts[0]);
      window = parts[1];
    }
    result.push(window);
  }
  return result;
}
