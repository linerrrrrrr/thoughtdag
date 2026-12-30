import { compact, markRead, recordKey, type ReadingRecord, type ReadingSource, type ReadMark } from './model.ts';

export interface PdfProgress {
  bookmark?: { page: number; a: number };
  aid?: string;
}

type Rect = [number, number, number, number];
type Span = [number, number, number] | [number, null, null, Rect, Rect];
type Event = {
  kind: string;
  surface: 'node' | 'detail';
  spans?: Span[];
  pass?: string;
  ms?: number;
  gestureMs?: number;
  [field: string]: unknown;
};
// The surrounding reading record already owns the document and revision key.
export type PdfJournalEntry = [at: number, session: string, seq: number, event: Event];
export type PdfActivityEntry = [[key: string, at: number, session: string, seq: number], Event];

const index = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const token = (s: unknown): s is string => typeof s === 'string' && /^[\w.:-]{1,96}$/.test(s);
const pair = (a: unknown) => Array.isArray(a) && a.length === 2 && a.every(index) && a[0] > 0;
const rect = (r: unknown): r is Rect => Array.isArray(r) && r.length === 4 && r.every(Number.isSafeInteger);
const span = (s: unknown): s is Span => Array.isArray(s) && index(s[0]) && s[0] > 0 && (
  s.length === 3 && index(s[1]) && index(s[2]) && s[2] > s[1]
  || s.length === 5 && s[1] === null && s[2] === null && rect(s[3]) && rect(s[4])
);

export function validateProgress(value: PdfProgress): PdfProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid PDF progress');
  const { bookmark, aid } = value;
  if (bookmark !== undefined && (!bookmark || !index(bookmark.page) || !bookmark.page || !index(bookmark.a))
    || aid !== undefined && !['guide', 'wave', 'off'].includes(aid)) throw Error('Invalid PDF progress');
  return { ...(bookmark && { bookmark: { page: bookmark.page, a: bookmark.a } }), ...(aid && { aid }) };
}

const kinds = new Set(['drag', 'pen', 'select', 'advance', 'annotate', 'revisit', 'inferred', 'tip', 'frame',
  'wave-rest', 'region', 'navigate', 'viewport', 'after']);

/** Only keep document coordinates and activity metadata. Never retain a DOM
 * object, text layer, selected string or arbitrary fields from an import. */
function clean(entry: PdfJournalEntry): PdfJournalEntry {
  if (!Array.isArray(entry) || entry.length !== 4) throw Error('Invalid PDF journal entry');
  const [at, session, seq, raw] = entry;
  if (!index(at) || at > 8.64e15 || !token(session) || !index(seq) || !raw || !kinds.has(raw.kind)
    || raw.surface !== 'node' && raw.surface !== 'detail'
    || raw.pass !== undefined && !token(raw.pass)
    || raw.spans !== undefined && (!Array.isArray(raw.spans) || !raw.spans.every(span))
    || raw.ms !== undefined && (!index(raw.ms) || raw.ms > 86400000)
    || raw.gestureMs !== undefined && !index(raw.gestureMs)) throw Error('Invalid PDF activity');
  const event: Event = { kind: raw.kind, surface: raw.surface };
  if (raw.pass) event.pass = raw.pass;
  if (raw.spans) event.spans = raw.spans;
  if (raw.ms !== undefined) event.ms = raw.ms;
  if (raw.gestureMs !== undefined) event.gestureMs = raw.gestureMs;
  for (const field of ['n', 'dir', 'part', 'delta', 'page', 'rate']) {
    if (Number.isFinite(raw[field])) event[field] = raw[field];
  }
  for (const field of ['from', 'to', 'origin', 'target', 'where']) {
    if (pair(raw[field])) event[field] = raw[field];
  }
  if (raw.kind === 'inferred' && token(raw.from)) event.from = raw.from;
  if (Array.isArray(raw.rects) && raw.rects.every(rect)) event.rects = raw.rects;
  if (raw.boost === true) event.boost = true;
  if (raw.update === true) event.update = true;
  if (raw.tool === 'read' || raw.tool === 'highlight') event.tool = raw.tool;
  if (typeof raw.unit === 'string' && ['line', 'page', 'wheel', 'sentence'].includes(raw.unit)) event.unit = raw.unit;
  if (typeof raw.cause === 'string' && ['pointer', 'wheel', 'key', 'guide', 'drag'].includes(raw.cause)) event.cause = raw.cause;
  return [at, session, seq, event];
}

function compare(a: PdfJournalEntry, b: PdfJournalEntry) {
  return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] - b[2]);
}

export function validateJournal(input: PdfJournalEntry[]) {
  if (!Array.isArray(input)) throw Error('Invalid PDF journal');
  const sorted = input.map(clean).sort(compare);
  return sorted.filter((e, i) => !i || compare(e, sorted[i - 1]) !== 0);
}

type Page = { start: number; end: number; first: number };
const pageIndexes = new WeakMap<ReadingSource, Map<number, Page>>();
function pageIndex(source: ReadingSource) {
  let pages = pageIndexes.get(source);
  if (pages) return pages;
  pages = new Map();
  for (const [i, p] of source.parts.entries()) {
    if (!p.page) continue;
    const page = pages.get(p.page);
    if (page) page.end = p.end;
    else pages.set(p.page, { start: p.start, end: p.end, first: i });
  }
  pageIndexes.set(source, pages);
  return pages;
}

export function pageSpans(source: ReadingSource, start: number, end: number) {
  const spans: [number, number, number][] = [];
  for (const [page, bounds] of pageIndex(source)) {
    if (bounds.start >= end) break;
    if (bounds.end <= start) continue;
    spans.push([page, Math.max(0, start - bounds.start), Math.min(end, bounds.end) - bounds.start]);
  }
  return spans;
}

/** Legacy marks only retain the last timestamp. Do not synthesize earlier
 * visits or convert passive pointer dwell into an endpoint observation. */
function legacy(source: ReadingSource, record: ReadingRecord) {
  const entries: PdfJournalEntry[] = [];
  const gestures = new Map<string, Span[]>();
  for (const mark of record.reads ?? []) {
    const { page, start, kind, at, surface = 'node' } = mark;
    if (!page || start === undefined || (kind !== 'drag' && kind !== 'pen') || !index(at)) continue;
    const bounds = pageIndex(source).get(page);
    const text = compact(mark.text);
    if (!bounds || !text || start < bounds.start || start + text.length > bounds.end || !source.text.startsWith(text, start)) continue;
    const a = start - bounds.start, pass = kind + '-' + at;
    const spans = gestures.get(pass) ?? [];
    if (!spans.length) {
      gestures.set(pass, spans);
      entries.push([at, 'legacy', entries.length, { kind, surface, pass, spans }]);
    }
    spans.push([page, a, a + text.length]);
  }
  return entries.sort(compare);
}

export function activityEntries(source: ReadingSource, record: ReadingRecord): PdfActivityEntry[] {
  const key = recordKey(source);
  return (record.pdfJournal ?? legacy(source, record)).map(([at, session, seq, event]) => [[key, at, session, seq], event]);
}

// Only the existing search/return UI needs a short excerpt. Keep full lengths
// in the numeric journal, and never duplicate page text for guided reading.
function excerpt(source: ReadingSource, [page, a, b]: Span) {
  if (a === null || b === null) return;
  const bounds = pageIndex(source).get(page);
  if (!bounds || bounds.start + b > bounds.end) return;
  const start = bounds.start + a;
  let end = Math.min(bounds.start + b, start + 420);
  if (/[\uDC00-\uDFFF]/.test(source.text[end])) end--;
  if (end <= start) return;
  const pieces: string[] = [];
  for (let i = bounds.first; i < source.parts.length; i++) {
    const part = source.parts[i];
    if (part.start >= end) break;
    if (part.end <= start) continue;
    let pos = part.start, value = '';
    for (const c of part.text) {
      if (pos >= end) break;
      if (pos >= start) value += c;
      if (!/\s/u.test(c)) pos += c.length;
    }
    pieces.push(value.trim());
  }
  return { page, start, text: pieces.join(' ') };
}

function marks(source: ReadingSource, event: Event) {
  const kind: ReadMark['kind'] = event.kind === 'tip' ? 'dwell' : event.kind === 'pen' ? 'pen' : 'drag';
  const spans = event.spans ?? [];
  const ms = kind === 'dwell' ? event.ms ?? 0 : event.gestureMs ?? 0;
  return spans.flatMap((s, i) => {
    const hit = excerpt(source, s);
    const share = Math.round(ms * (i + 1) / spans.length) - Math.round(ms * i / spans.length);
    return hit ? [{ ...hit, kind, surface: event.surface, ms: share }] : [];
  });
}

function undoSelection(source: ReadingSource, record: ReadingRecord, event: Event) {
  const reads = [...(record.reads ?? [])];
  for (const hit of marks(source, event)) {
    const i = reads.findIndex(m => m.kind === hit.kind && m.start === hit.start && m.page === hit.page
      && compact(m.text) === compact(hit.text));
    if (i < 0) continue;
    const old = reads[i];
    if (old.count === 1) reads.splice(i, 1);
    else reads[i] = { ...old, count: old.count - 1, ms: Math.max(0, old.ms - hit.ms) };
  }
  return { ...record, reads, gestures: Math.max(0, (record.gestures ?? 0) - 1) };
}

/** Only process newly inserted keys. A repeated flush is a no-op, and the
 * last revision of a keyboard selection replaces its earlier extent. */
export function appendActivity(source: ReadingSource, record: ReadingRecord, entries: PdfActivityEntry[]): ReadingRecord {
  if (record.paused || !entries.length) return record;
  const key = recordKey(source);
  const batch = validateJournal(entries.flatMap<PdfJournalEntry>(([[owner, at, session, seq], event]) =>
    owner === key ? [[at, session, seq, event]] : []));
  if (!batch.length) return record;
  const journal = [...(record.pdfJournal ?? legacy(source, record))];
  let next = record, changed = false;
  for (const entry of batch) {
    let lo = 0, hi = journal.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (compare(journal[i], entry) < 0) lo = i + 1;
      else hi = i;
    }
    if (lo < journal.length && compare(journal[lo], entry) === 0) continue;
    const [at, session,, event] = entry;
    const { kind, pass } = event;
    if (kind === 'select' && pass) {
      let i = journal.length - 1;
      for (; i >= 0; i--) {
        const e = journal[i];
        if (e[1] === session && e[3].kind === 'select' && e[3].pass === pass) break;
      }
      if (i >= lo) continue;
      if (i >= 0) {
        next = undoSelection(source, next, journal[i][3]);
        journal.splice(i, 1);
        lo--;
      }
    }
    journal.splice(lo, 0, entry);
    changed = true;
    if (!['drag', 'select', 'pen', 'tip'].includes(kind)) continue;
    const summary = marks(source, event);
    if (summary.length) next = markRead(next, summary, at);
    else if (kind !== 'tip' && event.spans?.length) next = { ...next, gestures: (next.gestures ?? 0) + 1 };
  }
  return changed ? { ...next, pdfJournal: journal } : record;
}
