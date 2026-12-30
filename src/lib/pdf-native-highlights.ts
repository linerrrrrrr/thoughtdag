import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import type { PdfAnnotation } from '../types';
import { isPdfPointNote, pdfQuadContains } from './pdf-mark';

type Rect = PdfAnnotation['rects'][number];
type View = ReturnType<PDFPageProxy['getViewport']>;
const clamp = (x: number) => Math.max(0, Math.min(1, x));

export function annotationString(dict: PDFDict, name: string) {
  const data = dict.lookup(PDFName.of(name));
  return data instanceof PDFString || data instanceof PDFHexString ? data.decodeText() : '';
}
function number(dict: PDFDict, key: string) {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFNumber && Number.isFinite(value.asNumber()) ? value.asNumber() : undefined;
}
function numbers(dict: PDFDict, key: string) {
  const data = dict.lookup(PDFName.of(key));
  if (!(data instanceof PDFArray)) return [];
  return data.asArray().map((_, i) => {
    const n = data.lookup(i);
    return n instanceof PDFNumber ? n.asNumber() : NaN;
  });
}
function color(dict: PDFDict) {
  const c = numbers(dict, 'C');
  if (!c.every(Number.isFinite)) return '#ffeb3b';
  const rgb = c.length === 1 ? [c[0], c[0], c[0]] : c.length === 3 ? c
    : c.length === 4 ? c.slice(0, 3).map(channel => (1 - channel) * (1 - c[3])) : [1, .92, .23];
  return '#' + rgb.map(x => Math.round(clamp(x) * 255).toString(16).padStart(2, '0')).join('');
}
function created(dict: PDFDict) {
  const date = annotationString(dict, 'CreationDate') || annotationString(dict, 'M');
  if (!date) return '';
  try { return PDFString.of(date).decodeDate().toISOString(); } catch { return ''; }
}

// Convert every corner, including rotated and cropped pages. Both common PDF
// quad orders describe the same polygon after sorting around its centre.
function geometry(item: PDFDict, view: View) {
  const rects: Rect[] = [], quads: number[][] = [];
  let slanted = false;
  const project = (x: number, y: number) => {
    const [u, v] = view.convertToViewportPoint(x, y);
    return [u / view.width, v / view.height];
  };
  const add = (points: number[][]) => {
    if (points.some(pair => !pair.every(Number.isFinite))) return;
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
    if (right <= x || bottom <= y || right <= 0 || bottom <= 0 || x >= 1 || y >= 1) return;
    const cx = (x + right) / 2, cy = (y + bottom) / 2;
    points.sort(([a, b], [c, d]) => Math.atan2(b - cy, a - cx) - Math.atan2(d - cy, c - cx));
    slanted ||= points.some(([a, b]) => (a !== x && a !== right) || (b !== y && b !== bottom));
    rects.push([x, y, right - x, bottom - y]);
    quads.push(points.flat());
  };
  const coords = numbers(item, 'QuadPoints');
  for (let j = 0; j + 7 < coords.length; j += 8) {
    add([0, 2, 4, 6].map(k => project(coords[j + k], coords[j + k + 1])));
  }
  if (!rects.length) {
    const [l, b, r, t] = numbers(item, 'Rect');
    add([project(l, b), project(r, b), project(r, t), project(l, t)]);
  }
  return { rects, quads: slanted ? quads : undefined };
}

// Index runs once per annotated page. Repeated quads share their quote, and
// scanned regions without a text layer never acquire invented text.
export async function pageQuotes(page: PDFPageProxy, view: View = page.getViewport({ scale: 1 })) {
  const rows = new Map<number, number[]>(), cache = new Map<string, string>();
  const runs: { text: string[]; rtl: boolean; x: number; y: number; dx: number; dy: number }[] = [];
  const bucket = (y: number) => Math.floor(clamp(y) * 160);
  const content = await page.getTextContent();
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [a, b, , , x, y] = item.transform;
    const len = Math.hypot(a, b);
    if (!len) continue;
    const vertical = item.dir === 'ttb';
    const ux = (vertical ? b : a) / len, uy = (vertical ? -a : b) / len;
    const px = x - uy * len * .35, py = y + ux * len * .35;
    const advance = vertical ? item.height : item.width;
    const [u, v] = view.convertToViewportPoint(px, py);
    const [endX, endY] = view.convertToViewportPoint(px + advance * ux, py + advance * uy);
    const dx = (endX - u) / view.width, dy = (endY - v) / view.height;
    const top = v / view.height;
    const text = Array.from(item.str);
    if (item.dir === 'rtl') text.reverse();
    const index = runs.push({ text, rtl: item.dir === 'rtl', x: u / view.width, y: top, dx, dy }) - 1;
    for (let row = bucket(Math.min(top, top + dy)); row <= bucket(Math.max(top, top + dy)); row++) {
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row)!.push(index);
    }
  }
  return (rect: Rect, quad?: number[]) => {
    const key = (quad ?? rect).join(',');
    if (cache.has(key)) return cache.get(key)!;
    const [x, y, w, h] = rect;
    const matches = new Set<number>();
    for (let row = bucket(y); row <= bucket(y + h); row++) {
      for (const index of rows.get(row) ?? []) matches.add(index);
    }
    const fragments: string[] = [];
    for (const index of [...matches].sort((a,b) => a - b)) {
      const run = runs[index];
      const chars = run.text.filter((_, i) => {
        const f = (i + .5) / run.text.length;
        const cx = run.x + f * run.dx, cy = run.y + f * run.dy;
        return cx >= x && cx <= x + w && cy >= y && cy <= y + h && (!quad || pdfQuadContains(quad, cx, cy));
      });
      if (chars.length) fragments.push((run.rtl ? chars.reverse() : chars).join(''));
    }
    const value = fragments.join(' ').trim();
    cache.set(key, value);
    return value;
  };
}

export function annotationType(item: PDFDict) {
  return item.lookup(PDFName.of('Subtype'))?.toString();
}

/** Native identity is independent of quote and bounds. Names can be missing or
 * duplicated. The page-local index addresses the exact object in this revision. */
export async function readSavedCanvasMarks(bytes: Uint8Array, doc: PDFDocumentProxy, previous: PdfAnnotation[]) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const result: PdfAnnotation[] = [];
  const native = previous.filter(mark => mark.native);
  const byName = new Map<string, PdfAnnotation>(), byRef = new Map<string, PdfAnnotation>();
  const byPosition = new Map<string, PdfAnnotation[]>();
  const ambiguous = new Set<string>();
  for (const mark of previous) {
    const name = mark.native ? mark.native.name : mark.id;
    if (name) {
      if (byName.has(name)) ambiguous.add(name);
      byName.set(name, mark);
    }
    if (mark.native?.ref) byRef.set(mark.native.ref, mark);
  }
  for (const name of ambiguous) byName.delete(name);
  const position = (page: number, rects: Rect[]) => page + ':' + rects.map(r => r.map(n => n.toFixed(5)).join(',')).join(';');
  // If a PDF editor renumbers objects, consume coincident marks in file order.
  // Include color and author so swapping two layers does not swap their links.
  const fingerprint = (page: number, rects: Rect[], paint: string, author?: string) =>
    position(page, rects) + ':' + paint + ':' + (author ?? '');
  for (const mark of native.reverse()) {
    const key = fingerprint(mark.page, mark.rects, mark.color, mark.native?.author);
    const list = byPosition.get(key);
    if (list) list.push(mark);
    else byPosition.set(key, [mark]);
  }
  const used = new Set<string>();
  const reserved = new Set(previous.map(mark => mark.id));
  for (const [index, source] of pdf.getPages().entries()) {
    let items: PDFArray | undefined;
    try { items = source.node.Annots(); } catch { continue; }
    if (!items?.size()) continue;
    const page = index + 1;
    let proxy: PDFPageProxy | undefined;
    let quotes: Awaited<ReturnType<typeof pageQuotes>> | undefined;
    for (let i = 0; i < items.size(); i++) {
      try {
        const item = items.lookup(i);
        if (!(item instanceof PDFDict)) continue;
        const type = annotationType(item);
        if (type !== '/Highlight' && type !== '/Text') continue;
        const name = annotationString(item, 'NM');
        const named = byName.get(name);
        const previousMark = named && !used.has(named.id) ? named : undefined;
        const owned = previousMark && !previousMark.native && isPdfPointNote(previousMark) === (type === '/Text') ? previousMark : undefined;
        if (!owned && (type !== '/Highlight' || ((number(item, 'F') ?? 0) & (1 | 2 | 32 | 64 | 128 | 512)))) continue;
        proxy ??= await doc.getPage(page);
        const view = proxy.getViewport({ scale: 1 });
        const { rects, quads } = geometry(item, view);
        if (!rects.length) continue;
        const contents = annotationString(item, 'Contents');
        if (owned) {
          used.add(owned.id);
          result.push({ ...owned, page, rects, color: color(item), comment: contents === (owned.text ?? '') && !owned.comment ? undefined : contents || undefined });
          continue;
        }
        const obj = items.get(i);
        const ref = obj instanceof PDFRef ? obj.toString() : undefined;
        const paint = color(item), author = annotationString(item, 'T') || undefined;
        const known = ref && byRef.get(ref);
        const sameRef = known && !used.has(known.id) && known.native?.name === (name || undefined)
          && known.native?.author === author && known.page === page && position(page, known.rects) === position(page, rects) ? known : undefined;
        let match = previousMark ?? sameRef;
        if (!match && native.length) {
          const list = byPosition.get(fingerprint(page, rects, paint, author));
          while (list?.length && !match) {
            const candidate = list.pop()!;
            if (!used.has(candidate.id)) match = candidate;
          }
        }
        const root = 'pdf-' + page + '-' + (ref?.replaceAll(' ', '-') ?? 'direct-' + i);
        let id = match?.id ?? root;
        if (!match) {
          let suffix = 1;
          while (reserved.has(id) || used.has(id)) id = root + '-' + suffix++;
        }
        used.add(id);
        quotes ??= await pageQuotes(proxy, view).catch(() => () => '');
        const extract = quotes;
        const text = rects.map((rect, idx) => extract(rect, quads?.[idx])).filter(Boolean).join('\n');
        const opacity = number(item, 'CA');
        result.push({ id, kind: 'highlight', page, rects, color: paint, createdAt: created(item),
          text: text || undefined, textAligned: true, comment: contents && contents.trim() !== text ? contents : undefined,
          native: { index: i, name: name || undefined, ref, author,
            opacity: opacity === undefined ? undefined : clamp(opacity), quads } });
      } catch { /* One invalid annotation must not hide the rest of the page. */ }
    }
  }
  return result;
}
