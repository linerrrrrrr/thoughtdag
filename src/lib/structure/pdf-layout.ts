import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PaperLine } from './model';

export interface PdfRow {
  text: string;
  line: Omit<PaperLine, 'start'>;
  face: string;
  size: number;
}

interface Piece {
  x: number; y: number; w: number; h: number; ascent: number;
  face: string; value: string;
}

const unit = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 100000) / 100000;

function join(pieces: Piece[], page: number, width: number, height: number): PdfRow {
  pieces.sort((a, b) => a.x - b.x);
  let text = '', x1 = 0, top = height, bottom = 0;
  const stops: number[] = [];
  let primary = pieces[0];
  for (const p of pieces) {
    if (p.value.length > primary.value.length) primary = p;
    const gap = p.x - x1;
    if (text && gap > p.h * .18 && /[a-z0-9]$/i.test(text) && /^[a-z0-9]/i.test(p.value)) text += ' ';
    else if (text && gap > p.h * .7) text += ' ';
    if (pieces.length > 1) stops.push(text.length, unit(p.x / width));
    text += p.value;
    x1 = Math.max(x1, p.x + p.w);
    top = Math.min(top, p.y - p.ascent * p.h);
    bottom = Math.max(bottom, p.y + (1 - p.ascent) * p.h);
  }
  return { text, line: { page, y: unit(primary.y / height), top: unit(top / height), bottom: unit(bottom / height),
    left: unit(pieces[0].x / width), right: unit(x1 / width), stops: stops.length > 2 ? stops.slice(2) : undefined },
    face: primary.face, size: Math.round(primary.h * 10) / 10 };
}

/** PDF painting order may start with a footer or visit the columns of a matrix vertically.
 * Build one visual line per baseline before assigning offsets or recognizing headings. */
export async function pageRows(page: PDFPageProxy, signal: AbortSignal) {
  const view = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  signal.throwIfAborted();
  const pieces: Piece[] = [];
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
    const h = Math.max(1, item.height || Math.hypot(item.transform[2], item.transform[3]));
    pieces.push({ x, y, h, w: Math.abs(item.width), value: item.str.trim(), face: item.fontName,
      ascent: content.styles[item.fontName]?.ascent ?? .84 });
  }
  pieces.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: PdfRow[] = [];
  let group: Piece[] = [];
  const flush = () => {
    if (!group.length) return;
    const row = join(group, page.pageNumber, view.width, view.height);
    const folio = (row.line.y > .898 || row.line.y < .063) && /^[-—–·\s]*\d+[-—–·\s]*$/u.test(row.text);
    if (!folio) lines.push(row);
    group = [];
  };
  for (const part of pieces) {
    const last = group.at(-1);
    if (last && part.value === last.value && Math.abs(part.x - last.x) < .35 && Math.abs(part.y - last.y) < .35) continue;
    if (group.length && part.y - group[0].y > Math.max(2.4, Math.min(group[0].h, part.h) * .43)) flush();
    group.push(part);
  }
  flush();
  return { lines, ratio: view.height / view.width };
}

/** Bound outstanding PDF work and consume the results in page order. */
export async function* documentRows(doc: PDFDocumentProxy, signal: AbortSignal) {
  for (let number = 1; number <= doc.numPages; number += 4) {
    signal.throwIfAborted();
    const batch = await Promise.all(Array.from({ length: Math.min(4, doc.numPages + 1 - number) },
      async (_, k) => pageRows(await doc.getPage(number + k), signal)));
    signal.throwIfAborted();
    yield { number, batch };
  }
}

function mostCommon<T>(rows: PdfRow[], key: (r: PdfRow) => T) {
  const totals = new Map<T, number>();
  for (const row of rows) totals.set(key(row), (totals.get(key(row)) ?? 0) + row.text.length);
  return [...totals].sort((a, b) => b[1] - a[1])[0]?.[0];
}

const byNumber = /^(?:第[\d一二三四五六七八九十百千〇零两A-Z]+(部分|卷|篇|册|大章|章|节)|(?:chapter|section|part)\s+[\divxlcdm]+\b)/i;
const numberedSubheading = /^[（(][一二三四五六七八九十百]+[）)]/;
const numberedList = /^[（(]\d+[）)]/;
const entries = /(?:\.{5,}|…{3,}|·{5,})\s*\d+/u;
const sectionCode = /^#[A-Z]+\d+(?:[.．\s-]|[^A-Za-z0-9])/;
const plain = (s: string) => s.replace(/\s/g, '');

/** Favor PDF bookmarks when present. For untagged books, compare repeated
 * numbering and type against the document's own body face, not a fixed template. */
export function inferHeadings(rows: PdfRow[], labels: { cover: string; contents: string }) {
  const found: { row: number; title: string; depth: number }[] = [];
  if (!rows.length) return found;
  const size = mostCommon(rows, r => r.size) || 12;
  const bodyFace = mostCommon(rows.filter(r => r.size === size), r => r.face);
  const toc = new Map<number, number>();
  for (const r of rows) if (entries.test(plain(r.text))) toc.set(r.line.page, (toc.get(r.line.page) ?? 0) + 1);
  const contents = [...toc].filter(([, n]) => n >= 3).map(([page]) => page);
  const start = contents[0] ?? Infinity;
  const front = start > 1 && start < Infinity;
  const first = rows[0].line.page;
  const cover = front && rows.some(r => r.line.page === first && r.size > size * 1.4);
  const intro = cover ? rows.findIndex(r => r.line.page > first && r.line.page < start) : -1;
  let part = 0, chapter = 0, section = 0;
  let lastPage = 0;
  for (const [i, r] of rows.entries()) {
    const page = r.line.page, top = page !== lastPage;
    lastPage = page;
    let title = r.text.replace(/\s+/g, ' ').trim();
    const s = plain(title), large = r.size > size * 1.07;
    if (front && page < start && i === 0 && cover) { found.push({ row: i, title: labels.cover, depth: 1 }); continue; }
    if (i === intro && large && title.length < 65) { found.push({ row: i, title, depth: 1 }); continue; }
    if (page === start && top) { found.push({ row: i, title: labels.contents, depth: 1 }); continue; }
    if ((toc.get(page) ?? 0) >= 3 || entries.test(s) || title.length > 128 || !s) continue;
    const marker = byNumber.exec(/^[a-z]/i.test(title) ? title : s);
    let depth = 0;
    if (marker && (large || r.size >= size * .92 && !/[，。！？,?!]/.test(title))) {
      const kind = marker[1] ?? marker[0].split(/\s/)[0].toLowerCase();
      if (/^(部分|卷|篇|册|part)$/.test(kind)) {
        part = depth = 1; chapter = section = 0;
        title = title.replace(/——/u, ' · ');
      } else if (/^(节|section)$/.test(kind)) {
        section = depth = (chapter || part) + 1;
      } else {
        chapter = depth = part + 1; section = 0;
        title = title.replace(/^第\s*([A-Z])\s*大章\s*/u, '第$1大章 ');
      }
    } else if (large && /^附录|^appendix\b/i.test(title)) {
      part = chapter = section = 0; depth = 1;
    } else if (large && sectionCode.test(title)) {
      section = depth = (chapter || part) + 1;
      title = title.replace(/^(#[A-Z]+\d+)[.．]\s*/u, '$1 ');
    } else if (section && r.size >= size * .92 && (large || r.face !== bodyFace) &&
      (numberedSubheading.test(s) || (large && numberedList.test(s) && !/[=+<>]/u.test(s)))) {
      depth = section + 1;
    } else if (top && i === 0 && !front && large && title.length <= 64) {
      depth = 1;
    } else if (/^#{1,6}\s+\S/u.test(title)) {
      depth = title.indexOf(' '); title = title.slice(depth).trim();
    }
    if (depth) found.push({ row: i, title, depth: Math.min(9, depth) });
  }
  return found;
}

export function markContinuations(rows: PdfRow[], headings: Set<number>) {
  const lefts = new Map<number, number>();
  for (const { line } of rows) lefts.set(line.page, Math.min(lefts.get(line.page) ?? 1, line.left ?? 0));
  for (let i = 1; i < rows.length; i++) {
    const { line, size } = rows[i], prev = rows[i - 1];
    if (headings.has(i) || headings.has(i - 1) || line.page !== prev.line.page) continue;
    const indent = line.left! - lefts.get(line.page)!;
    const gap = line.top! - prev.line.bottom!;
    if (Math.abs(size - prev.size) < size * .16 && indent < .024 && prev.line.right! > .7 && gap < .028) line.continues = true;
  }
}
