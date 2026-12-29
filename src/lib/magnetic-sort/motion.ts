import type { SortRect } from './geometry';
import { prefersReducedMotion } from '../motion';

export const MAGNETIC_REORDER_MS = 170;

export const MAGNETIC_DRAG_THRESHOLD = 5;
export const MAGNETIC_DRAG_DETACH = 56;
export function sortRect(element: Element): SortRect {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}
export function captureCards(cards: ReadonlyMap<string, HTMLElement>, hiddenId?: string): Map<string, SortRect> {
  return new Map([...cards].filter(([id, card]) => id !== hiddenId && card.isConnected).map(([id, card]) => [id, sortRect(card)]));
}
/** Slots never transform; only the card inside them receives the FLIP motion. */
export function animateCards(
  before: ReadonlyMap<string, SortRect>, cards: ReadonlyMap<string, HTMLElement>, slots: ReadonlyMap<string, HTMLElement>, scale: number, hiddenId?: string,
) {
  const animations: Animation[] = [];
  if (prefersReducedMotion() || scale <= 0) return () => undefined;
  for (const [id, card] of cards) {
    const previous = before.get(id), slot = slots.get(id);
    if (!previous || !slot || id === hiddenId || !card.isConnected || typeof card.animate !== 'function') continue;
    const next = sortRect(slot), dx = (previous.x - next.x) / scale, dy = (previous.y - next.y) / scale;
    if (Math.abs(dx) < .25 && Math.abs(dy) < .25) continue;
    animations.push(card.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'translate(0,0)' }], {
      duration: MAGNETIC_REORDER_MS, easing: 'cubic-bezier(.2,.75,.2,1)',
    }));
  }
  return () => animations.forEach(animation => animation.cancel());
}
export function settleAvatar(avatar: HTMLElement, to: SortRect, scale: number): Promise<void> {
  if (prefersReducedMotion() || typeof avatar.animate !== 'function') return Promise.resolve();
  const from = sortRect(avatar), dx = (to.x - from.x) / scale, dy = (to.y - from.y) / scale;
  const animation = avatar.animate([{ transform: 'translate(0,0)' }, { transform: `translate(${dx}px,${dy}px)` }], {
    duration: MAGNETIC_REORDER_MS, easing: 'cubic-bezier(.2,.75,.2,1)', fill: 'forwards',
  });
  return animation.finished.then(() => undefined, () => undefined);
}
