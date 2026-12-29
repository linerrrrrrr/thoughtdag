import type { pdfReview } from '../../lib/reading/pdf-tracker';
import { closeSide, useSideView } from '../side-chat/side-chat-view';

export type ReviewView = NonNullable<ReturnType<typeof pdfReview.view>>;
export type ReviewBridge = typeof pdfReview;
export interface ReviewState {
  Panel: typeof import('./ReviewPanel').default;
  v: ReviewView;
  bridge: ReviewBridge;
  panel: boolean;
  restore: () => void;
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

// Reserve the same point on the visible page when adding/removing the overview rail.
export function pin(v: ReviewView, bridge: ReviewBridge) {
  const tools = v.el.querySelector('.pdf-document-controls');
  if (!tools || !v.sc.isConnected) return () => {};
  const line = () => {
    const edge = tools.getBoundingClientRect().bottom;
    return edge + (v.sc.getBoundingClientRect().bottom - edge) * 0.36;
  };
  const paper = bridge.pageAt(v, line());
  if (!paper) return () => {};
  const rect = paper.getBoundingClientRect();
  if (!rect.height) return () => {};
  const ratio = (line() - rect.top) / rect.height;
  return () => {
    if (!paper.isConnected || !v.view.isConnected) return;
    bridge.sync(v);
    const next = paper.getBoundingClientRect();
    v.sc.scrollTop += (next.top + ratio * next.height - line()) / (v.factor || 1);
  };
}

function leave(restoreFocus: boolean) {
  if (!current) return;
  const { v, bridge } = current;
  const restore = pin(v, bridge);
  publish(null);
  v.el.style.removeProperty('--heat-rail');
  bridge.close(v, restoreFocus);
  requestAnimationFrame(() => {
    if (!current) restore();
  });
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
  if (!view?.reading || view.owner !== state.v.book.id) {
    leave(false);
    return;
  }
  const panel = view.mode === 'dock';
  if (state.panel !== panel) publish({ ...state, panel });
});
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    detach();
    closePdfReview();
  });

export function setReviewPanel(visible: boolean) {
  if (!current) return;
  const { v } = current;
  if (v.detail) {
    publish({ ...current, panel: visible });
    return;
  }
  useSideView.setState({ view: { owner: v.book.id, reading: true, mode: visible ? 'dock' : 'rail' } });
  if (!visible)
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
  if (!v || !v.el.isConnected) return;
  if (current?.v === v) {
    setReviewPanel(true);
    return;
  }
  leave(false);
  const restore = pin(v, bridge);
  bridge.open(v);
  if (!v.detail) useSideView.setState({ view: { owner: v.book.id, mode: 'dock', reading: true } });
  else if (useSideView.getState().view?.reading) closeSide();
  publish({ v, bridge, panel: true, restore, Panel });
}
