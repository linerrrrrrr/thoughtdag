import { lineAt, paragraphs, type Passage, type Structure } from './model';

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
export interface SourceLine extends Passage {
  top: number; bottom: number; left: number; right: number;
  page: number; paragraph: number; paragraphEnd?: number; text: string;
  heading?: boolean; font?: string; stops?: number[];
}
export interface PageBox {
  number: number; top: number; bottom: number;
}
// Geometry stays private. Passing a 670-page line table as enumerable props
// makes development builds walk every glyph on each divider or zoom change.
export class ReadingSurface {
  readonly #lines: SourceLine[];
  readonly #pages: PageBox[];
  readonly width: number;
  readonly height: number;
  readonly lineHeight: number;
  readonly measurementFace: string;
  readonly textScale: number;

  constructor(lines: SourceLine[], pages: PageBox[], width: number, height: number, font: string, lineHeight = 0, textScale = 1) {
    this.#lines = lines;
    this.#pages = pages;
    this.width = width;
    this.height = height;
    this.measurementFace = font;
    this.lineHeight = lineHeight;
    this.textScale = textScale;
  }

  get lines() { return this.#lines; }
  get pages() { return this.#pages; }
}

export function rowAt<T extends { top: number }>(rows: readonly T[], y: number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].top <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function paperSurface(index: Pick<Structure, 'lines' | 'body' | 'pageRatios'>, width: number, font: string,
  { preserveGaps = false } = {}): ReadingSurface {
  const pages: PageBox[] = [];
  let height = 0;
  for (const ratio of index.pageRatios ?? []) {
    const top = height;
    height += width * (ratio > 0 ? ratio : Math.SQRT2);
    pages.push({ number: pages.length + 1, top, bottom: height });
  }
  const lines: SourceLine[] = [];
  const rows = index.lines ?? [];
  for (const [i, location] of rows.entries()) {
    const page = pages[location.page - 1];
    if (!page) continue;
    const scale = page.bottom - page.top;
    const text = index.body.slice(location.start, location.end ?? rows[i + 1]?.start).trimEnd();
    const top = page.top + scale * (location.top ?? Math.max(0, location.y - .017));
    const bottom = page.top + scale * (location.bottom ?? location.y + .004);
    lines.push({ start: location.start, end: location.start + text.length, top, bottom, text,
      left: width * (location.left ?? .07), right: width * (location.right ?? .93),
      page: location.page, paragraph: location.continues ? (lines.at(-1)?.paragraph ?? i) : i, stops: location.stops });
  }
  // Split the physical whitespace between neighboring lines just once. Superscripts and
  // multi-part formulas can arrive out of order, but a boundary may never run backwards.
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1], line = lines[i];
    // A page thumbnail can point directly into a drawing between two text rows.
    // Keep that area outside both rows. boundary() still divides their coverage.
    if (prev.page !== line.page || (preserveGaps && prev.bottom <= line.top)) continue;
    const edge = Math.max(prev.top + .01, (prev.bottom + line.top) / 2);
    prev.bottom = edge;
    line.top = edge;
    line.bottom = Math.max(line.bottom, edge + .01);
  }
  return new ReadingSurface(lines, pages, width, height, font);
}

let context: CanvasRenderingContext2D | null;
function measure(font: string) {
  if (typeof document !== 'undefined') context ??= document.createElement('canvas').getContext('2d');
  // Mirror the registered body/heading faces on an offscreen measurement canvas.
  if (context) Object.assign(context, { font });
  return (text: string) => context?.measureText(text).width ?? text.length * 14;
}

function fitRow(text: string, available: number, metric: (s: string) => number) {
  let lo = 1, hi = Math.min(text.length, 256);
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (metric(text.slice(0, mid)) <= available) lo = mid;
    else hi = mid - 1;
  }
  if (lo < text.length && /\w/.test(text[lo]) && /\w/.test(text[lo - 1])) {
    const space = text.slice(0, lo).lastIndexOf(' ');
    if (space > lo * .5) lo = space + 1;
  }
  // Keep closing punctuation with the preceding glyph when a Chinese line wraps.
  while (lo > 1 && (/[，、；。！？：）》」』】…]/.test(text.charAt(lo)) || /[（《「『【]/.test(text.charAt(lo - 1)))) lo--;
  if (/[\uDC00-\uDFFF]/.test(text.charAt(lo))) lo++;
  return lo;
}

/** Yield periodically so a temporary reading copy can be abandoned as soon as the original arrives. */
export function* textLayout(body: string, width: number, fontSize: number, family: string, scale = 1): Generator<void, ReadingSurface> {
  const lines: SourceLine[] = [];
  const pad = clamp(width * .064, 16, 48);
  const lineHeight = Math.round(fontSize * 1.86), font = fontSize + 'px ' + family;
  let y = pad + 24;
  for (const [paragraph, row] of paragraphs(body).entries()) {
    const heading = /^#{1,6}\s/.test(row.text);
    const face = heading ? '600 ' + fontSize * 1.125 + 'px ' + family : font;
    let metric = measure(face);
    let offset = 0;
    while (offset < row.text.length) {
      const size = fitRow(row.text.slice(offset, offset + 258), width - pad * 2, metric);
      const text = row.text.slice(offset, offset + size);
      const start = row.start + offset;
      lines.push({ start, end: start + size, top: y, bottom: y + lineHeight, text, paragraph,
        page: 0, left: pad, right: pad + metric(text), font: face, heading });
      offset += size;
      y += lineHeight;
      if (lines.length % 64 === 0) {
        yield;
        // Another measurement can change the shared canvas font between slices.
        if (offset < row.text.length) metric = measure(face);
      }
    }
    y += fontSize * .8;
  }
  return new ReadingSurface(lines, [], width, y + pad, font, lineHeight, scale);
}

export function textSurface(body: string, width: number, fontSize: number, family: string, scale = 1) {
  const layout = textLayout(body, width, fontSize, family, scale);
  let part = layout.next();
  while (!part.done) part = layout.next();
  return part.value;
}

export function sourceLine(view: ReadingSurface, at: number) {
  return view.lines[Math.max(0, lineAt(view.lines, at))];
}

const widths = new WeakMap<SourceLine, number[]>();
function edges(view: ReadingSurface, row: SourceLine) {
  const cache = widths.get(row);
  if (cache) return cache;
  const samples = [0], metric = measure(row.font ?? view.measurementFace);
  let x = 0;
  for (const glyph of row.text) {
    x += metric(glyph);
    if (glyph.length === 2) samples.push(x);
    samples.push(x);
  }
  const result: number[] = [];
  const marks = [...(row.stops ?? []), samples.length - 1, row.right / view.width];
  let start = 0, left = row.left;
  for (let i = 0; i < marks.length; i += 2) {
    const end = marks[i], right = marks[i + 1] * view.width;
    const scale = (right - left) / Math.max(samples[end] - samples[start], .01);
    for (let k = start; k <= end; k++) result[k] = left + (samples[k] - samples[start]) * scale;
    start = end; left = right;
  }
  widths.set(row, result);
  return result;
}

export function pointAt(view: ReadingSurface, at: number, end = false) {
  const row = sourceLine(view, end ? at - 1 : at);
  if (!row) return { x: 0, y: 0 };
  const offset = clamp(at - row.start, 0, row.text.length);
  return { x: edges(view, row)[offset] ?? row.right, y: end ? row.bottom : row.top };
}

export function lineNear(view: ReadingSurface, y: number) {
  const rowIndex = rowAt(view.lines, y);
  const row = view.lines[rowIndex];
  const next = view.lines[rowIndex + 1];
  return next && y >= boundary(view, next.start).y ? next : row;
}

export function positionAt(view: ReadingSurface, x: number, y: number) {
  const row = lineNear(view, y);
  if (!row) return 0;
  if (y < row.top) return row.start;
  if (y > row.bottom) return row.end;
  const positions = edges(view, row);
  let i = 0;
  while (i < positions.length - 1 && x > (positions[i] + positions[i + 1]) / 2) i++;
  if (/[\uDC00-\uDFFF]/.test(row.text.charAt(i))) i++;
  return row.start + i;
}

export function autoRange(view: ReadingSurface, at: number): Passage {
  const i = Math.max(0, lineAt(view.lines, at)), line = view.lines[i];
  if (!line) return { start: 0, end: 0 };
  let a = i, b = i;
  while (a && view.lines[a - 1].paragraph === line.paragraph) a--;
  while (view.lines[b + 1]?.paragraph === line.paragraph) b++;
  return { start: view.lines[a].start, end: view.lines[b].end };
}

interface Boundary { x: number; top: number; bottom: number; y: number }
function straight(y: number): Boundary { return { x: 0, top: y, bottom: y, y }; }

/** Adjacent ranges use exactly the same polyline, even across blank page margins. */
export function boundary(view: ReadingSurface, at: number): Boundary {
  const idx = lineAt(view.lines, at), row = view.lines[idx];
  if (!row || at <= view.lines[0].start) return straight(0);
  const bottom = row.bottom;
  if (at >= row.end) {
    const next = view.lines[idx + 1];
    if (!next) return straight(view.height);
    return straight(row.page !== next.page ? view.pages[row.page - 1].bottom : (bottom + next.top) / 2);
  }
  if (at === row.start) {
    const prev = view.lines[idx - 1];
    return straight(row.page !== prev.page ? view.pages[row.page - 1].top : (prev.bottom + row.top) / 2);
  }
  // Even a single word needs a non-empty span on the vertical rail. Use
  // source offsets for progress, since formula glyph positions can repeat.
  const progress = (at - row.start) / (row.end - row.start);
  return { top: row.top, bottom, x: pointAt(view, at).x, y: row.top + (bottom - row.top) * progress };
}

// A shared edge joins the flow rail to the actual character box. The turn
// stays inside the left page margin instead of cutting through the text.
export function boundaryPath(edge: Boundary, view: ReadingSurface, top: number, height: number, inset: number, reverse = false) {
  const y = (v: number) => clamp(v - top, -2, height + 2);
  const left = -inset, right = view.width + inset;
  const turn = Math.min(5, edge.x);
  if (edge.top === edge.bottom) return reverse ? 'V' + y(edge.y) + 'H' + left : 'M' + left + ' ' + y(edge.y) + 'H' + right;
  if (reverse) return 'V' + y(edge.top) + 'H' + edge.x + 'V' + y(edge.bottom) + 'H' + turn + 'V' + y(edge.y) + 'H' + left;
  return 'M' + left + ' ' + y(edge.y) + 'H' + turn + 'V' + y(edge.bottom) + 'H' + edge.x + 'V' + y(edge.top) + 'H' + right;
}

export function coveragePath(view: ReadingSurface, part: Passage, top: number, height: number, inset = 0) {
  const a = boundary(view, part.start), b = boundary(view, part.end);
  if (a.bottom > a.top && a.top === b.top && a.bottom === b.bottom) {
    // Remove retraced edges so a short selection never outlines unselected words.
    const y = (v: number) => clamp(v - top, -2, height + 2);
    return 'M' + -inset + ' ' + y(a.y) + 'H' + Math.min(5, a.x) + 'V' + y(b.y) + 'H' + -inset + 'Z' +
      'M' + a.x + ' ' + y(a.top) + 'H' + b.x + 'V' + y(a.bottom) + 'H' + a.x + 'Z';
  }
  return boundaryPath(a, view, top, height, inset) + boundaryPath(b, view, top, height, inset, true) + 'Z';
}

export function searchStructure(index: Structure, term: string) {
  const q = term.trim().toLocaleLowerCase();
  if (!q) return [];
  const result: Passage[] = [];
  const body = index.body.toLocaleLowerCase();
  let start = 0;
  while ((start = body.indexOf(q, start)) !== -1 && result.length < 3000) {
    result.push({ start, end: start + q.length });
    start += q.length;
  }
  for (const s of index.sections) {
    if (s.title.toLocaleLowerCase().includes(q) && !result.some(r => r.start >= s.start && r.start < s.start + s.title.length + 8)) {
      result.push({ start: s.start, end: s.start + 1 });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}
