import type { OverviewRulerMark } from './overview-ruler';

type Reveal = (mark: OverviewRulerMark) => void;
const hosts = new WeakMap<HTMLElement, Reveal>();

export function registerDocxRulerHost(element: HTMLElement, reveal: Reveal) {
  hosts.set(element, reveal);
  return () => { hosts.delete(element); };
}

/** The live editor moves between its canvas and reader hosts. Only its
 * current owner can scroll it; an unmounted or loading card opens the reader. */
export function revealMountedDocxHighlight(card: HTMLElement, mark: OverviewRulerMark): boolean {
  if (!mark.documentMarkId && !mark.section) return false;
  for (const host of card.querySelectorAll<HTMLElement>('[data-office-preview], [data-office-ruler-host]')) {
    const reveal = hosts.get(host);
    if ((host.dataset.officePreview ?? host.dataset.officeRulerHost) !== mark.attachmentId || !reveal) continue;
    reveal(mark);
    return true;
  }
  return false;
}
