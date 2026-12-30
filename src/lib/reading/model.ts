import type { Cue } from '../video';
import type { PdfJournalEntry, PdfProgress } from './pdf-journal';

/** Coordinates are UTF-16 offsets in a whitespace-free reading copy, or seconds
 * on a media timeline. They never depend on zoom, scrolling or font metrics. */
export interface SourceRef {
  nodeId: string;
  fileId?: string;
  revision: string;
}
export interface Passage {
  text: string;
  start: number;
  end: number;
  page?: number;
  time?: [number, number];
}
export interface ReadingSource extends SourceRef {
  name: string;
  text: string;
  parts: Passage[];
  video?: boolean;
}
export interface Quote extends SourceRef {
  text: string;
  page?: number;
  start?: number;
  time?: number;
}
export type ReadKind = 'click' | 'hold' | 'drag' | 'pen' | 'dwell';
export interface ReadMark {
  surface?: 'node' | 'detail';
  start?: number;
  text: string;
  page?: number;
  kind: ReadKind;
  count: number;
  ms: number;
  at: number;
}
export type Interval = [number, number];
export interface ReadingRecord {
  paused?: boolean;
  reads?: ReadMark[];
  gestures?: number;
  pdfJournal?: PdfJournalEntry[];
  pdfProgress?: PdfProgress;
}
export type ReadingRecords = Record<string, ReadingRecord>;

export const compact = (text: string) => text.replace(/\s+/gu, '');
export const recordKey = (s: SourceRef) => JSON.stringify([s.nodeId, s.fileId ?? '', s.revision]);
export function sourceRef({ nodeId, fileId, revision }: SourceRef): SourceRef {
  return { nodeId, fileId, revision };
}

export function bodyRevision(text: string) {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 33) + text.charCodeAt(i)) >>> 0;
  return text.length + '-' + hash.toString(36);
}

/** Match PDF page breaks from the extractor and the explicit OCR page markers.
 * Preserve empty pages so repeated headers still resolve to their own page. */
export function indexText(text: string, pdfPages?: number, cues?: Cue[]) {
  const parts: Passage[] = [];
  let offset = 0;
  const append = (value: string, page?: number, time?: [number, number]) => {
    const str = value.trim();
    if (!str) return;
    const end = offset + compact(str).length;
    parts.push({ text: str, start: offset, end, page, time });
    offset = end;
  };
  const appendPage = (value: string, page?: number) => {
    for (const paragraph of value.split(/\r?\n/)) {
      // Keep abbreviations and decimal numbers together. Limit exceptionally
      // long unpunctuated runs so a single sample does not span a whole page.
      for (const sentence of paragraph.split(/(?<=[。！？!?；])|(?<=[.;])\s+/u)) {
        for (let i = 0; i < sentence.length;) {
          let end = Math.min(i + 420, sentence.length);
          if (/[\uDC00-\uDFFF]/.test(sentence.charAt(end))) end--;
          append(sentence.slice(i, end), page);
          i = end;
        }
      }
    }
  };
  if (cues) {
    for (const cue of cues) append(cue.text, undefined, [cue.start, cue.end]);
  } else if (pdfPages) {
    const marked = text.split(/<!--\s*tdag-page:(\d+)\s*-->/);
    if (marked.length > 1) {
      appendPage(marked[0]);
      for (let i = 1; i < marked.length; i += 2) appendPage(marked[i + 1], Number(marked[i]));
    } else {
      const pages = text.includes('\f') ? text.split('\f') : text.split(/\r?\n\r?\n/);
      if (pages.length === pdfPages) pages.forEach((p, i) => appendPage(p, i + 1));
      else appendPage(text, pdfPages === 1 ? 1 : undefined);
    }
  } else appendPage(text);
  return { parts, text: parts.map(p => compact(p.text)).join('') };
}

export function findPassage(source: ReadingSource, text: string, page?: number, before = '', after = '') {
  const needle = compact(text);
  if (!needle) return;
  const first = page && source.parts[0]?.page ? source.parts.find(p => p.page === page) : undefined;
  if (page && source.parts[0]?.page && !first) return;
  const limit = first ? source.parts.find(p => p.page && p.page > page!)?.start ?? source.text.length : source.text.length;
  const prefix = compact(before).slice(-48), suffix = compact(after).slice(0, 48);
  let best = -1, score = -1, tied = false;
  for (let i = source.text.indexOf(needle, first?.start ?? 0); i >= 0 && i + needle.length <= limit; i = source.text.indexOf(needle, i + 1)) {
    let left = 0, right = 0;
    while (left < prefix.length && source.text[i - 1 - left] === prefix[prefix.length - 1 - left]) left++;
    while (right < suffix.length && source.text[i + needle.length + right] === suffix[right]) right++;
    if (left + right > score) {
      best = i;
      score = left + right;
      tied = false;
    } else if (left + right === score) tied = true;
  }
  // A repeated, unanchored quote is still a read, without assigning it to an arbitrary occurrence.
  return best < 0 || tied ? undefined : best;
}

export function markRead(record: ReadingRecord, marks: Omit<ReadMark, 'count' | 'at'>[], at: number): ReadingRecord {
  if (record.paused || !marks.length) return record;
  const reads = [...(record.reads ?? [])];
  for (const mark of marks) {
    const i = reads.findIndex(m => m.kind === mark.kind && m.page === mark.page && m.start === mark.start && compact(m.text) === compact(mark.text));
    const previous = i < 0 ? undefined : reads.splice(i, 1)[0];
    reads.push({ ...mark, at, ms: (previous?.ms ?? 0) + Math.max(0, Math.round(mark.ms)), count: (previous?.count ?? 0) + 1 });
  }
  return { ...record, reads, gestures: (record.gestures ?? 0) + Number(marks.some(m => m.kind !== 'dwell')) };
}

/** Carry text evidence through an explicit save only where it still has a
 * unique destination. Do not reuse page coordinates from other revisions. */
export function rebaseTextReads(record: ReadingRecord, before: ReadingSource, after: ReadingSource): ReadingRecord {
  if (record.pdfJournal || before.video || after.video || before.nodeId !== after.nodeId || before.fileId !== after.fileId) return {};
  const reads: ReadMark[] = [];
  let gestures = 0;
  for (const mark of record.reads ?? []) {
    const text = compact(mark.text);
    const pos = mark.start;
    const prefix = pos === undefined ? '' : before.text.slice(Math.max(0, pos - 48), pos);
    const suffix = pos === undefined ? '' : before.text.slice(pos + text.length, pos + text.length + 48);
    const start = findPassage(after, text, undefined, prefix, suffix);
    if (start === undefined) continue;
    reads.push({ ...mark, start, page: undefined });
    if (mark.kind !== 'dwell') gestures += mark.count;
  }
  return { ...(record.paused && { paused: true }), ...(reads.length && { reads, gestures }) };
}

/** Count deliberate passes over this occurrence, including a wider selection
 * around it. Equal words elsewhere and a resting pointer are independent. */
export function passageCount(record: ReadingRecord | undefined, quote: Pick<Quote, 'start' | 'text' | 'page'>) {
  const text = compact(quote.text);
  if (!text) return 0;
  let count = 0;
  for (const mark of record?.reads ?? []) {
    if (mark.kind === 'dwell') continue;
    if (mark.start !== undefined && quote.start !== undefined) {
      if (mark.start <= quote.start && mark.start + compact(mark.text).length >= quote.start + text.length) count += mark.count;
    } else if (mark.start === quote.start && mark.page === quote.page && compact(mark.text) === text) count += mark.count;
  }
  return count;
}

export function lastPassage(record: ReadingRecord | undefined) {
  const reads = record?.reads;
  if (!reads) return;
  for (let i = reads.length - 1; i >= 0; i--) if (reads[i].kind !== 'dwell') return reads[i];
}

/** Resolve query hits within the recorded selections. A sweep across a
 * sentence also covers a shorter word in it, at that exact occurrence.
 * Hover time is independent of deliberate reading passes. */
export function wordEvidence(record: ReadingRecord, query: string) {
  const needle = compact(query).toLowerCase();
  const hits = new Map<number, { start: number; text: string; page?: number; count: number; dwell: number; at: number }>();
  if (!needle) return [];
  for (const mark of record.reads ?? []) {
    if (mark.start === undefined) continue;
    const original = compact(mark.text), text = original.toLowerCase();
    if (text.length !== original.length) continue;
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) {
      const start = mark.start + i;
      const item = hits.get(start) ?? { start, text: original.slice(i, i + needle.length), page: mark.page,
        count: 0, dwell: 0, at: 0 };
      if (mark.kind === 'dwell') item.dwell += mark.ms;
      else item.count += mark.count;
      item.at = Math.max(item.at, mark.at);
      hits.set(start, item);
    }
  }
  return [...hits.values()].sort((a, b) => b.at - a.at || a.start - b.start);
}

/** Return the union, so rereading a passage increases its count, not its length. */
export function union(ranges: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [a, b] of [...ranges].sort(([x], [y]) => x - y)) {
    if (!(a < b && Number.isFinite(a) && Number.isFinite(b))) continue;
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function covered(ranges: Interval[], from: number, to: number) {
  return ranges.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
}

const readCache = new WeakMap<ReadMark[], Interval[]>();
function readingRanges(record: ReadingRecord) {
  if (!record.reads) return [];
  let ranges = readCache.get(record.reads);
  if (!ranges) {
    ranges = union(record.reads.flatMap<Interval>(r => r.start === undefined || r.kind === 'dwell'
      ? [] : [[r.start, r.start + compact(r.text).length]]));
    readCache.set(record.reads, ranges);
  }
  return ranges;
}

export function readingProgress(source: ReadingSource, record: ReadingRecord) {
  const total = source.text.length;
  const exposure = covered(readingRanges(record), 0, total);
  return { total, exposure, fraction: total ? exposure / total : 0 };
}
