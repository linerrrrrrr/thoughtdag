import type { QueueRect } from './geometry';

/** Local interaction timings; they do not schedule network or runtime work. */
export const PROMPT_QUEUE_MOTION = {
  reorder: 170,
  guideReceipt: 200,
  nodeOpening: 360,
  contentReveal: 180,
} as const;

const openings = new Map<string, { rect: QueueRect; at: number }>();

export function rememberQueueOpening(nodeId: string, row: HTMLElement) {
  openings.set(nodeId, { rect: row.getBoundingClientRect(), at: Date.now() });
  if (openings.size > 128) openings.delete(openings.keys().next().value!);
}

export function takeQueueOpening(nodeId: string) {
  const opening = openings.get(nodeId);
  openings.delete(nodeId);
  return opening && Date.now() - opening.at < 1_000 ? opening.rect : undefined;
}

const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Capture before changing order. Call once in layout effect after the same IDs move. */
export function captureQueueRows(rows: ReadonlyMap<string, HTMLElement>): Map<string, DOMRect> {
  return new Map([...rows].map(([id, row]) => [id, row.getBoundingClientRect()]));
}

export function animateQueueReorder(
  before: ReadonlyMap<string, DOMRect>, rows: ReadonlyMap<string, HTMLElement>, canvasScale: number,
): () => void {
  if (reduced() || canvasScale <= 0) return () => undefined;
  const animations: Animation[] = [];
  for (const [id, row] of rows) {
    const old = before.get(id);
    if (!old) continue;
    const delta = (old.top - row.getBoundingClientRect().top) / canvasScale;
    if (Math.abs(delta) < .25) continue;
    animations.push(row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
      duration: PROMPT_QUEUE_MOTION.reorder, easing: 'cubic-bezier(.2,.75,.2,1)',
    }));
  }
  return () => animations.forEach(animation => animation.cancel());
}

/** Run only after accepted receipt has been persisted and rendered on its original turn. */
export function animateGuideBubble(bubble: HTMLElement, canvasScale: number): () => void {
  if (reduced() || canvasScale <= 0) return () => undefined;
  const animation = bubble.animate([
    { opacity: .35, transform: `translateY(${8 / canvasScale}px)` },
    { opacity: 1, transform: 'translateY(0)' },
  ], { duration: PROMPT_QUEUE_MOTION.guideReceipt, easing: 'ease-out' });
  return () => animation.cancel();
}

/** The item and new node already share their full width. Reveal height only;
 * never scale text horizontally or resize the logical graph to fake animation.
 * Connector rendering should use final geometry until this visual finishes. */
export function animateQueuedNodeOpening(
  nodeShell: HTMLElement, from: QueueRect, canvasScale: number, content?: HTMLElement,
): { finished: Promise<void>; cancel: () => void } {
  if (reduced() || canvasScale <= 0) return { finished: Promise.resolve(), cancel: () => undefined };
  const to = nodeShell.getBoundingClientRect();
  if (to.height <= 0) return { finished: Promise.resolve(), cancel: () => undefined };
  const bottomCrop = Math.max(0, 100 - from.height / to.height * 100);
  const dx = (from.x - to.x) / canvasScale, dy = (from.y - to.y) / canvasScale;
  const shellAnimation = nodeShell.animate([
    { clipPath: `inset(0 0 ${bottomCrop}% 0)`, transform: `translate(${dx}px,${dy}px)` },
    { clipPath: 'inset(0 0 0 0)', transform: 'translate(0,0)' },
  ], { duration: PROMPT_QUEUE_MOTION.nodeOpening, easing: 'cubic-bezier(.2,.75,.2,1)' });
  const contentAnimation = content?.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: PROMPT_QUEUE_MOTION.contentReveal, delay: 100, fill: 'backwards',
  });
  return {
    finished: shellAnimation.finished.then(() => undefined, () => undefined),
    cancel: () => { shellAnimation.cancel(); contentAnimation?.cancel(); },
  };
}
