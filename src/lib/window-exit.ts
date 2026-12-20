export interface ExitRequest {
  // Browsers and vetoed reloads have no window-close action to resume.
  intent: 'close' | 'restart' | null;
}

let reviewRequested: ExitRequest | null = null;
let confirmedClose: (() => boolean) | undefined;
const blocked = new WeakMap<BeforeUnloadEvent, boolean>();
const listeners = new Set<() => void>();
export const exitReviewRequested = () => reviewRequested;
export function subscribeExitReview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function requestReview(request: ExitRequest | null) {
  if (request === reviewRequested) return;
  reviewRequested = request;
  listeners.forEach(listener => listener());
}
export const dismissExitReview = () => requestReview(null);

export async function resumeWindowExit(request: ExitRequest) {
  // Consume once, before closing. A new write can still veto that close
  // and start a separate wait with its own up-to-date set of blockers.
  if (request !== reviewRequested) return;
  dismissExitReview();
  if (request.intent === 'restart') await window.desktop?.installUpdate?.();
  if (request.intent === 'close') await window.desktop?.closeWindow?.();
}

/** Every guard sees the same decision for one native unload. A later
 * navigation must check its own current drafts and writes again. */
export function blockWindowUnload(event: BeforeUnloadEvent): boolean {
  const prior = blocked.get(event);
  if (prior !== undefined) return prior;
  if (confirmedClose) {
    const isCurrent = confirmedClose;
    confirmedClose = undefined;
    if (isCurrent()) {
      blocked.set(event, false);
      return false;
    }
  }
  event.preventDefault();
  blocked.set(event, true);
  const native = event.isTrusted && window.desktop?.waitForCloseIntent?.();
  if (native) void native.then(intent => requestReview({ intent }));
  else requestReview({ intent: null });
  return true;
}

export async function closeReviewedWindow(isCurrent: () => boolean) {
  const close = window.desktop?.closeWindow;
  if (!close || !isCurrent()) return;
  confirmedClose = isCurrent;
  try { await close(); }
  finally { if (confirmedClose === isCurrent) confirmedClose = undefined; }
}
