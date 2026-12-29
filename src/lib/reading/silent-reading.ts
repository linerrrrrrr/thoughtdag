// Every duration in the inference engine is in integer milliseconds.
// A time interval belongs to at most one fragment. Visibility constrains
// eligibility; it never generates reading time without two explicit anchors.
export type Anchor = { id: string; offset: number };
export type Part = { id: string; index: number; page: number; paragraph: number; text: string };
export type Book = { parts: Part[]; lookup: Map<string, Part> };
export type VisibleRun = [number, number];
export type Frame = { start: number; end: number; runs: VisibleRun[] };
export type Pace = { rate: number; samples: number };
export type PaceSample = { paragraph: number; rate: number };
export type Gap = {
  v: 1;
  at: number;
  span: number;
  left: Anchor;
  right: Anchor;
  frames: Frame[];
  pace: Pace;
  interrupted?: boolean;
};
export type EstimateReason =
  | 'normal'
  | 'limited'
  | 'short'
  | 'long'
  | 'jump'
  | 'hidden'
  | 'reverse'
  | 'empty'
  | 'interrupted'
  | 'partial';
export type Share = {
  paragraph: number;
  page: number;
  units: number;
  visible: number;
  quota: number;
  ms: number;
  index: number;
  windows: [number, number][];
};
export type Allocation = {
  reason: EstimateReason;
  from: number;
  to: number;
  fromPage: number;
  toPage: number;
  span: number;
  stable: number;
  excluded: number;
  undecided: number;
  ms: number;
  rows: Share[];
  units: number;
  parts: Record<string, number>;
};
export const baseline: Pace = { rate: 5, samples: 0 };
export const settleMs = 180;
export const maxPauseMs = 90000;
export const maxGapMs = 300000;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
const lengthOf = (t: string) => t.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

// Retain one recent observation per paragraph. Never use inferred intervals
// as training labels or treat the reference speed as measured eye movement.
export function paceFrom(samples: PaceSample[]): Pace {
  const rates = new Map<number, number>();
  for (const s of samples) {
    if (s.paragraph > 0 && !rates.has(s.paragraph) && s.rate >= 2 && s.rate <= 10) rates.set(s.paragraph, s.rate);
    if (rates.size >= 21) break;
  }
  const n = rates.size;
  if (n < 6) return { rate: baseline.rate, samples: n };
  const list = [...rates.values()].sort((a, b) => a - b);
  const med = (list[(n - 1) >> 1] + list[n >> 1]) / 2;
  const rate = clamp((5 * 6 + med * n) / (n + 6), 3, 8);
  return { rate: Math.round(rate * 10) / 10, samples: n };
}
export function makeBook(parts: Omit<Part, 'index'>[]): Book {
  const ordered = parts.map((p, index) => ({ ...p, index }));
  return { parts: ordered, lookup: new Map(ordered.map((p) => [p.id, p])) };
}
export function runsOf(indices: number[]): VisibleRun[] {
  const runs: VisibleRun[] = [];
  for (const n of indices) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else if (!last || n > last[1]) runs.push([n, n]);
  }
  return runs;
}
export function isVisible(frame: Frame, index: number) {
  return frame.runs.some(([lo, hi]) => lo <= index && index <= hi);
}
type Piece = { part: Part; units: number };
function between(book: Book, start: Anchor, end: Anchor) {
  const first = book.lookup.get(start.id),
    last = book.lookup.get(end.id);
  if (!first || !last || !first.paragraph || !last.paragraph) return 'jump';
  if (first.index > last.index || (first === last && start.offset > end.offset)) return 'reverse';
  if (first.page > last.page || last.index - first.index > 300) return 'jump';
  const pieces: Piece[] = [];
  let previous = first;
  for (let i = first.index; i <= last.index; i++) {
    const part = book.parts[i];
    if (!part.paragraph || part.paragraph < previous.paragraph || part.paragraph > previous.paragraph + 1)
      return 'jump';
    previous = part;
    const value = part.text.slice(part === first ? start.offset : 0, part === last ? end.offset : undefined);
    const units = lengthOf(value);
    if (units) pieces.push({ part, units });
  }
  return pieces;
}
export function rangeUnits(book: Book, start: Anchor, end: Anchor) {
  const pieces = between(book, start, end);
  return typeof pieces === 'string' ? 0 : pieces.reduce((n, p) => n + p.units, 0);
}
function tidyFrames(gap: Gap) {
  const frames: Frame[] = [];
  let cursor = 0;
  for (const frame of gap.frames) {
    const start = clamp(Math.round(frame.start), cursor, gap.span);
    const end = clamp(Math.round(frame.end), start, gap.span);
    if (end > start) {
      frames.push({ start, end, runs: frame.runs });
      cursor = end;
    }
  }
  return frames;
}

export function inferGap(book: Book, gap: Gap, assign?: (part: Part, start: number, ms: number) => void): Allocation {
  const a = book.lookup.get(gap.left.id),
    b = book.lookup.get(gap.right.id);
  const frames = tidyFrames(gap);
  const stable = frames.reduce((n, f) => n + f.end - f.start, 0);
  const out: Allocation = {
    reason: 'normal',
    from: a?.paragraph ?? 0,
    to: b?.paragraph ?? 0,
    fromPage: a?.page ?? 0,
    toPage: b?.page ?? 0,
    span: gap.span,
    stable,
    excluded: gap.span - stable,
    undecided: stable,
    ms: 0,
    rows: [],
    units: 0,
    parts: {},
  };
  const reject = (reason: EstimateReason): Allocation => ({ ...out, reason });
  const pieces = between(book, gap.left, gap.right);
  if (typeof pieces === 'string') return reject(pieces);
  const rows = new Map<number, Share>();
  for (const { part, units } of pieces) {
    if (!rows.has(part.paragraph))
      rows.set(part.paragraph, {
        paragraph: part.paragraph,
        page: part.page,
        units: 0,
        visible: 0,
        quota: 0,
        ms: 0,
        index: part.index,
        windows: [],
      });
    rows.get(part.paragraph)!.units += units;
    out.units += units;
  }
  out.rows = Array.from(rows.values());
  if (out.units < 4) return reject('empty');
  let eligible = 0;
  for (const frame of frames) {
    const visible = new Set<number>();
    for (const { part } of pieces) if (isVisible(frame, part.index)) visible.add(part.paragraph);
    if (visible.size) eligible += frame.end - frame.start;
    for (const id of visible) {
      const row = rows.get(id)!;
      row.visible += frame.end - frame.start;
      row.windows.push([frame.start, frame.end]);
    }
  }
  if (gap.interrupted) return reject('interrupted');
  if (gap.span > maxGapMs || frames.some((f) => f.end - f.start > maxPauseMs)) return reject('long');
  if (!eligible) return reject('hidden');
  const expected = (out.units * 1000) / gap.pace.rate;
  if (eligible < Math.max(1000, expected * 0.5)) return reject('short');

  // Fixed quotas are computed before clipping. Lost time in one paragraph
  // cannot be transferred to another because it remained on screen longer.
  const budget = Math.min(eligible, Math.round(expected));
  let cumulative = 0,
    charged = 0,
    cursor = 0;
  for (const { part, units } of pieces) {
    cumulative += units;
    const target = Math.round((budget * cumulative) / out.units);
    const quota = target - charged;
    charged = target;
    const row = rows.get(part.paragraph)!;
    row.quota += quota;
    let need = quota;
    for (const f of frames) {
      if (!need) break;
      if (cursor >= f.end || !isVisible(f, part.index)) continue;
      const start = Math.max(cursor, f.start);
      const used = Math.min(need, f.end - start);
      assign?.(part, start, used);
      cursor = start + used;
      need -= used;
    }
    const assigned = quota - need;
    if (assigned) {
      out.parts[part.id] = assigned;
      out.ms += assigned;
      row.ms += assigned;
    }
  }
  out.undecided = out.stable - out.ms;
  if (out.ms < budget) out.reason = 'partial';
  else if (eligible > budget) out.reason = 'limited';
  else if (out.undecided > 0) out.reason = 'partial';
  return out;
}
