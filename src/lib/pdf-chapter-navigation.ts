import type { PageViewport } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import type { OverviewRulerMark } from './overview-ruler';
import { mapDocumentTextOffset, validDocumentTextOffset } from './document-anchor-offset';
import { markdownLabel } from './ruler-chapters';

export interface PdfDocumentTextLine {
  text: string;
  y: number;
  parts: { index: number; start: number; end: number }[];
}

/** Match the saved PDF block extractor: physical lines, including geometric
 * word gaps, retain their original text-item addresses. */
export function pdfDocumentTextLines(items: TextContent['items'], viewport: Pick<PageViewport, 'height' | 'convertToViewportPoint'>): PdfDocumentTextLine[] {
  const lines: PdfDocumentTextLine[] = [];
  let text = '', parts: PdfDocumentTextLine['parts'] = [], baseline: number | undefined, right: number | undefined;
  let y = 0, lineHeight = 0, index = 0;
  const flush = () => {
    if (text.trim()) lines.push({ text, y, parts });
    text = ''; parts = []; baseline = undefined; right = undefined; lineHeight = 0;
  };
  for (const item of items) {
    if (!('str' in item)) continue;
    const point = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const height = Math.abs(item.height) || Math.hypot(item.transform[2], item.transform[3]) || 10;
    if (baseline !== undefined && Math.abs(point[1] - baseline) > Math.max(2, Math.min(lineHeight, height) * .6)) flush();
    if (baseline === undefined) { baseline = point[1]; y = Math.max(0, Math.min(1, (point[1] - height) / viewport.height)); }
    const gap = right === undefined ? 0 : point[0] - right;
    if (text && item.str && !/\s$/.test(text) && !/^\s/.test(item.str) && gap > Math.max(1, height * .12)) text += ' ';
    const start = text.length;
    text += item.str;
    parts.push({ index: index++, start, end: text.length });
    right = point[0] + Math.abs(item.width);
    lineHeight = height;
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

export function annotatePdfChapterText(spans: readonly HTMLElement[], lines: readonly PdfDocumentTextLine[]): void {
  lines.forEach((line, index) => line.parts.forEach(part => {
    const span = spans[part.index];
    if (!span) return;
    span.dataset.pdfSourceLine = String(index);
    span.dataset.pdfSourceStart = String(part.start);
    span.dataset.pdfSourceY = String(line.y);
  }));
}

/** A paragraph offset succeeds only after the actual page's text layer can
 * identify the complete saved line and the particular source character. */
export function findPdfChapterPassage(page: HTMLElement, mark: OverviewRulerMark): Range | null {
  const anchor = mark.documentAnchor;
  if (!anchor || !validDocumentTextOffset(anchor.text, anchor.offset ?? 0)
    || Number(page.dataset.page) !== (anchor.page ?? mark.page)) return null;
  const groups = new Map<string, HTMLElement[]>();
  for (const span of page.querySelectorAll<HTMLElement>('.tdag-textlayer [data-pdf-source-line]')) {
    const id = span.dataset.pdfSourceLine!;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(span);
  }
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
  const lines = [...groups.values()].flatMap(spans => {
    spans.sort((a, b) => Number(a.dataset.pdfSourceStart) - Number(b.dataset.pdfSourceStart));
    let text = '';
    for (const span of spans) {
      const start = Number(span.dataset.pdfSourceStart);
      if (!Number.isInteger(start) || start < text.length) return [];
      text += ' '.repeat(start - text.length) + (span.textContent ?? '');
    }
    return [{ text, parts: spans.map(span => ({ span, start: Number(span.dataset.pdfSourceStart) })), y: Number(spans[0].dataset.pdfSourceY) }];
  });
  const needles = new Set([normalize(anchor.text), normalize(markdownLabel(anchor.text))]);
  const matches: typeof lines = [];
  for (let first = 0; first < lines.length; first++) {
    let text = '';
    const parts: typeof lines[number]['parts'] = [];
    for (let last = first; last < lines.length; last++) {
      if (last > first) text += '\n';
      const base = text.length, line = lines[last];
      parts.push(...line.parts.map(part => ({ span: part.span, start: base + part.start })));
      text += line.text;
      const normalized = normalize(text);
      if (needles.has(normalized)) { matches.push({ text, parts, y: lines[first].y }); break; }
      if (![...needles].some(needle => needle.startsWith(normalized + ' '))) break;
    }
  }
  let match = matches.length === 1 ? matches[0] : undefined;
  if (!match && anchor.y !== undefined) {
    const ordered = matches.filter(item => Number.isFinite(item.y) && Math.abs(item.y - anchor.y!) < .02)
      .sort((a, b) => Math.abs(a.y - anchor.y!) - Math.abs(b.y - anchor.y!));
    if (ordered.length === 1 || ordered.length > 1 && Math.abs(ordered[0].y - anchor.y) + .001 < Math.abs(ordered[1].y - anchor.y)) match = ordered[0];
  }
  if (!match) return null;
  const offset = mapDocumentTextOffset(anchor.text, match.text, anchor.offset ?? 0);
  if (offset === undefined) return null;
  const part = match.parts.find(item => item.start <= offset && offset < item.start + (item.span.textContent?.length ?? 0));
  if (!part) return null;
  const span = part.span;
  let local = offset - part.start;
  const walker = span.ownerDocument.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (local < node.length) {
      const range = span.ownerDocument.createRange();
      range.setStart(node, local);
      range.setEnd(node, Math.min(node.length, local + (node.data.codePointAt(local)! > 0xffff ? 2 : 1)));
      return range;
    }
    local -= node.length;
  }
  return null;
}
