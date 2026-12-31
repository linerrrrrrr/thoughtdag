import type { OfficeChange } from './office-package';

export type ReviewRow = OfficeChange & { nodeNumber: number; name: string; draft: boolean; card?: boolean; location: string; result?: string };
type Review = { rows: ReviewRow[]; resolve: (selected: number[]) => void };
let pending: Review | undefined;
const listeners = new Set<() => void>();
export const officeReviewSnapshot = () => pending;
export function subscribeOfficeReview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Only the application's review dialog can settle this request. The model
// protocol does not accept a confirmation token, boolean, or callback.
export function reviewOfficeEdits(rows: ReviewRow[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (pending) throw new Error('Another document review is still open.');
  return new Promise<Set<number>>(resolve => {
    const cancel = () => request.resolve([]);
    const request: Review = { rows, resolve(selected) {
      if (pending !== request) return;
      signal?.removeEventListener('abort', cancel);
      pending = undefined;
      listeners.forEach(listener => listener());
      resolve(new Set(selected));
    } };
    signal?.addEventListener('abort', cancel, { once: true });
    pending = request;
    listeners.forEach(listener => listener());
  });
}
