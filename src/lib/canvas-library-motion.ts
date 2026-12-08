import { PROMPT_QUEUE_MOTION } from './prompt-queue/motion';
import type { LibraryRect } from './canvas-library-geometry';

export const LIBRARY_DRAG_THRESHOLD = 5;
export const LIBRARY_DRAG_DETACH = 56;
export const libraryReducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export function libraryRect(element: Element): LibraryRect {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}
export function captureLibraryCards(cards: ReadonlyMap<string, HTMLElement>, hiddenId?: string): Map<string, LibraryRect> {
  return new Map([...cards].filter(([id, card]) => id !== hiddenId && card.isConnected).map(([id, card]) => [id, libraryRect(card)]));
}
/** Slots never transform; only the card inside them receives the FLIP motion. */
export function animateLibraryCards(
  before: ReadonlyMap<string, LibraryRect>, cards: ReadonlyMap<string, HTMLElement>, slots: ReadonlyMap<string, HTMLElement>, scale: number, hiddenId?: string,
) {
  const animations: Animation[] = [];
  if (libraryReducedMotion() || scale <= 0) return () => undefined;
  for (const [id, card] of cards) {
    const previous = before.get(id), slot = slots.get(id);
    if (!previous || !slot || id === hiddenId || !card.isConnected || typeof card.animate !== 'function') continue;
    const next = libraryRect(slot), dx = (previous.x - next.x) / scale, dy = (previous.y - next.y) / scale;
    if (Math.abs(dx) < .25 && Math.abs(dy) < .25) continue;
    animations.push(card.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'translate(0,0)' }], {
      duration: PROMPT_QUEUE_MOTION.reorder, easing: 'cubic-bezier(.2,.75,.2,1)',
    }));
  }
  return () => animations.forEach(animation => animation.cancel());
}
export function settleLibraryAvatar(avatar: HTMLElement, to: LibraryRect, scale: number): Promise<void> {
  if (libraryReducedMotion() || typeof avatar.animate !== 'function') return Promise.resolve();
  const from = libraryRect(avatar), dx = (to.x - from.x) / scale, dy = (to.y - from.y) / scale;
  const animation = avatar.animate([{ transform: 'translate(0,0)' }, { transform: `translate(${dx}px,${dy}px)` }], {
    duration: PROMPT_QUEUE_MOTION.reorder, easing: 'cubic-bezier(.2,.75,.2,1)', fill: 'forwards',
  });
  return animation.finished.then(() => undefined, () => undefined);
}
