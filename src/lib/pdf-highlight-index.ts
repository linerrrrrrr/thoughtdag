import type { PdfAnnotation } from '../types';
import { pdfHighlightRect } from './pdf-mark';

// Keep exact selections available across the two views without writing
// text from a private editor draft into the canvas or undo history.
export const officeHighlightQuotes = new WeakMap<PdfAnnotation, string>();

// Page order is independent of creation order. Keep each PDF layer addressable,
// even when the renderer paints several annotations on the same footprint.
export interface PdfHighlightEntry {
  mark: PdfAnnotation;
  rect: PdfAnnotation['rects'][number];
}

export function pdfHighlightIndex(annotations: readonly PdfAnnotation[]) {
  const entries: PdfHighlightEntry[] = [];
  for (const mark of annotations) {
    const rect = pdfHighlightRect(mark);
    if (rect) entries.push({ mark, rect });
  }
  entries.sort((a, b) => a.mark.page - b.mark.page || a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
  const numbers = new Map<string, number>();
  entries.forEach(({ mark }, i) => numbers.set(mark.id, i + 1));
  return { entries, numbers };
}

// A dense page can contain hundreds of marks on the same baseline.
// Keep the first legible label there. Every layer still has its own list row.
export function pdfPagePins(annotations: PdfAnnotation[], numbers: ReadonlyMap<string, number>, height: number) {
  const pins: { number: number; top: number; left: string }[] = [];
  if (!annotations.length) return pins;
  const marked = annotations.filter(mark => numbers.has(mark.id));
  marked.sort((a, b) => numbers.get(a.id)! - numbers.get(b.id)!);
  let previous = -Infinity;
  for (const mark of marked) {
    const [x, y, , h] = pdfHighlightRect(mark)!;
    const top = Math.max(9, Math.min((y + h / 2) * height, height - 9));
    if (top - previous < 20) continue;
    pins.push({ number: numbers.get(mark.id)!, top, left: `clamp(0px, ${Math.min(x * 100, 8)}% - 16px, 4.1%)` });
    previous = top;
  }
  return pins;
}
