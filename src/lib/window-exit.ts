let reviewRequested = false;
let confirmedClose: (() => boolean) | undefined;
const allowed = new WeakSet<BeforeUnloadEvent>();
const listeners = new Set<() => void>();
export const exitReviewRequested = () => reviewRequested;
export function subscribeExitReview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function requestReview(open: boolean) {
  if (open === reviewRequested) return;
  reviewRequested = open;
  listeners.forEach(listener => listener());
}
export const dismissExitReview = () => requestReview(false);

/** Every guard sees the same decision for one native unload. A later
 * navigation must check its own current drafts and writes again. */
export function blockWindowUnload(event: BeforeUnloadEvent): boolean {
  if (allowed.has(event)) return false;
  if (confirmedClose) {
    const isCurrent = confirmedClose;
    confirmedClose = undefined;
    if (isCurrent()) {
      allowed.add(event);
      return false;
    }
  }
  event.preventDefault();
  requestReview(true);
  return true;
}

export async function closeReviewedWindow(isCurrent: () => boolean) {
  const close = window.desktop?.closeWindow;
  if (!close || !isCurrent()) return;
  confirmedClose = isCurrent;
  try { await close(); }
  finally { if (confirmedClose === isCurrent) confirmedClose = undefined; }
}
