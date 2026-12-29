import type { PdfAnnotation } from '../types';

export function formatAnchorPages(page: number, additionalPages?: { page: number }[]): string {
  return [page, ...(additionalPages ?? []).map(part => part.page)].join(', ');
}

export function isPdfPointNote(mark: PdfAnnotation): boolean {
  if (mark.kind) return mark.kind === 'note';
  // Before the kind field, clicking with the comment tool made a fixed-size pin.
  const first = mark.rects?.[0];
  return !!first && mark.comment !== undefined && !mark.text
    && Math.abs(first[2] - .025) < 1e-6 && Math.abs(first[3] - .018) < 1e-6;
}

export function hasPdfText(mark: PdfAnnotation) {
  return !isPdfPointNote(mark) && !!mark.text?.trim();
}

/** Only numbered highlights with a usable page anchor can be navigated. */
export function pdfHighlightRect(mark: PdfAnnotation) {
  if (isPdfPointNote(mark) || !Number.isInteger(mark.page) || mark.page < 1) return;
  return mark.rects?.find(([x, y, w, h]) => [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0);
}

export function pdfQuadClip(mark: PdfAnnotation, index: number) {
  const points = mark.native?.quads?.[index];
  if (!points) return;
  const [x, y, w, h] = mark.rects[index];
  const percent = (v: number) => (v * 100).toFixed(3) + '%';
  return 'polygon(' + [0, 2, 4, 6].map(i => percent((points[i] - x) / w) + ' ' + percent((points[i + 1] - y) / h)).join(',') + ')';
}

export function pdfQuadContains(q: number[], u: number, v: number) {
  return [0, 2, 4, 6].every(i => {
    const j = (i + 2) % 8;
    return (q[j] - q[i]) * (v - q[i + 1]) >= (q[j + 1] - q[i + 1]) * (u - q[i]);
  });
}

export function containsPdfPoint(mark: PdfAnnotation, u: number, v: number) {
  return mark.rects.some(([x, y, w, h], index) => {
    if (u < x || u > x + w || v < y || v > y + h) return false;
    const q = mark.native?.quads?.[index];
    return !q || pdfQuadContains(q, u, v);
  });
}

/** Group only identical footprints for painting. Each member remains an
 * independent file annotation, comment and addressable ruler destination. */
export function pdfInkGroups(marks: PdfAnnotation[]) {
  const groups = new Map<string, PdfAnnotation[]>();
  for (const mark of marks) {
    const key = isPdfPointNote(mark) ? 'note:' + mark.id : JSON.stringify([mark.page, mark.native?.quads ?? mark.rects]);
    const group = groups.get(key);
    if (group) group.push(mark);
    else groups.set(key, [mark]);
  }
  return Array.from(groups.values());
}

export const PDF_PEN_COLOR = '#ffdf00';
export function pdfInkOpacity(mark: PdfAnnotation) {
  return mark.native?.opacity ?? (mark.color === PDF_PEN_COLOR ? .72 : .45);
}

export function pdfInkStyle(group: PdfAnnotation[]) {
  if (group.length === 1) return { backgroundColor: group[0].color || '#f4cc48', opacity: pdfInkOpacity(group[0]) };
  const rgb = [1, 1, 1];
  // Limit density, not the number of strokes. A large identical stack of
  // slightly off-yellow colors must not multiply all the way to black.
  const density = Math.min(1, 4 / group.length);
  for (const mark of group) {
    const color = /^#[a-f\d]{6}$/i.test(mark.color) ? mark.color : '#f4cc48';
    for (let channel = 0; channel < 3; channel++) {
      const offset = 1 + channel * 2;
      const component = parseInt(color.slice(offset, offset + 2), 16) / 255;
      rgb[channel] *= (1 - pdfInkOpacity(mark) * (1 - component)) ** density;
    }
  }
  return { backgroundColor: 'rgb(' + rgb.map(n => Math.round(n * 255)).join(',') + ')', opacity: 1 };
}
