// Live chapter comparison only. Keep the original picker, gestures and
// question bubbles; replace their automatic caption for known fixture IDs.
import { passageLabel as ordinal } from '../../../src/lib/ruler-reference-labels';
import { describe } from './labels.mjs';
export { referenceSummary } from '../../../src/lib/ruler-reference-labels';

const labels = new Map((window.demoInput?.scene?.chapterDemo ?? []).flatMap(book =>
  describe(book).map(row => ['ruler/chapter/' + book.id + '/attachment/' + row.id, row.caption])));

export function passageLabel(mark, number, t) {
  if (document.documentElement.dataset.chapterMode !== '0' && labels.has(mark.id)) return labels.get(mark.id);
  return ordinal(mark, number, t);
}
