import type { pdfReview } from '../../lib/reading/pdf-tracker';
import { pdfStackScale } from '../../lib/material-content-height';
import { closeSide, minimizeSide, useSideView } from '../side-chat/side-chat-view';

export type ReviewView = NonNullable<ReturnType<typeof pdfReview.view>>;
export type ReviewBridge = typeof pdfReview;
export interface ReviewState {
  Panel: typeof import('./ReviewPanel').default;
  v: ReviewView;
  bridge: ReviewBridge;
}

const listeners = new Set<() => void>();
let current: ReviewState | null = null;
let opening = 0;
export const getReview = () => current;
export function subscribeReview(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(value: ReviewState | null) {
  current = value;
  for (const listener of listeners) listener();
}

// Preserve the passage under a fixed point below the sticky toolbar during reflow.
export function pin(v: ReviewView, bridge: ReviewBridge, position = 0.36) {
  const tools = v.el.querySelector('.pdf-document-controls');
  const stack = v.view.querySelector<HTMLElement>('.pdf-document-pages');
  if (!tools || !stack || !v.sc.isConnected || v.sc.scrollTop <= 0) return null;
  const line = () => {
    const edge = tools.getBoundingClientRect().bottom;
    return edge + (v.sc.getBoundingClientRect().bottom - edge) * position;
  };
  const y = line();
  const paper = bridge.pageAt(v, y);
  if (!paper) return null;
  const rect = paper.getBoundingClientRect();
  if (!rect.height) return null;
  const offset = y - rect.top;
  return () => {
    const scale = pdfStackScale(stack);
    if (!paper.isConnected || !scale) return;
    const next = paper.getBoundingClientRect();
    // The page label above the paper keeps its own height.
    const distance = offset < 0 ? offset : offset * next.height / rect.height;
    v.sc.scrollBy({ top: (next.top + distance - line()) / scale, behavior: 'instant' });
    bridge.sync(v);
  };
}

function leave(restoreFocus: boolean) {
  if (!current) return;
  const { v, bridge } = current;
  publish(null);
  v.el.removeAttribute('data-reading-overview');
  v.el.style.removeProperty('--heat-rail');
  bridge.close(v, restoreFocus);
}

export function closePdfReview() {
  opening++;
  const side = useSideView.getState().view;
  const own = side?.reading && current && current.v.book.id === side.owner && !current.v.detail;
  leave(true);
  if (own) closeSide();
}

// Reading activity and conversations share the same dock and rail.
const detach = useSideView.subscribe(({ view }) => {
  const state = current;
  if (!state || state.v.detail) return;
  if (!view?.reading || view.mode !== 'dock' || view.owner !== state.v.book.id) leave(false);
});
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    detach();
    closePdfReview();
  });

export function collapsePdfReview() {
  if (!current || current.v.detail) return closePdfReview();
  opening++;
  const { v } = current;
  minimizeSide(v.book.id);
  v.el.closest('.react-flow__node')?.querySelector<HTMLElement>('[data-rail-reading]')?.focus({ preventScroll: true });
}

export async function openPdfReview(nodeId: string, detail = false, file?: string) {
  const request = ++opening;
  const side = useSideView.getState().view;
  // Keep normal reading and page navigation active until both modules are ready.
  const [{ pdfReview: bridge }, { default: Panel }] = await Promise.all([
    import('../../lib/reading/pdf-tracker'),
    import('./ReviewPanel'),
  ]);
  if (request !== opening || (!detail && useSideView.getState().view !== side)) return;
  const v = bridge.view(nodeId, detail, file);
  if (!v || !v.el.isConnected || current?.v === v) return;
  leave(false);
  bridge.open(v);
  if (!v.detail) useSideView.setState({ view: { owner: v.book.id, mode: 'dock', reading: true } });
  else if (useSideView.getState().view?.reading) closeSide();
  publish({ v, bridge, Panel });
}
