import { Component, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChartNoAxesColumn, Check } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { PdfPageView } from '../../lib/pdf-page-render-queue';
import { pdfReview } from '../../lib/reading/pdf-tracker';
import { closePdfReview, collapsePdfReview, getReview, openPdfReview, pin, subscribeReview } from './review';

interface EntryProps {
  nodeId: string;
  detail?: boolean;
  file?: string;
}
export function HistoryEntry({ nodeId, detail = false, file }: EntryProps) {
  const en = useI18n((s) => s.lang === 'en');
  const state = useSyncExternalStore(subscribeReview, getReview);
  const selected = state?.v.book.id === nodeId && state.v.detail === detail && (!file || state.v.book.file === file);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={selected}
      data-reading-entry={nodeId}
      data-review-entry=""
      onClick={() => (selected ? collapsePdfReview() : void openPdfReview(nodeId, detail, file))}
    >
      <ChartNoAxesColumn size={16} strokeWidth={1.75} />
      {en ? 'Reading activity' : '阅读记录'}
      {selected && <Check size={16} strokeWidth={1.75} />}
    </button>
  );
}

type WidthProps = Required<EntryProps> & { fitWidth: number };
type AnchorProps = WidthProps | { view: PdfPageView; width: number; height: number };

// The rail changes the available width first. ResizeObserver updates the
// sheets in a later commit, even after the review panel has unmounted.
export class ReadingAnchor extends Component<AnchorProps> {
  getSnapshotBeforeUpdate(previous: AnchorProps) {
    if ('view' in this.props) {
      // An unmeasured sheet above the destination can change height as it
      // mounts. Preserve the current center before paint, never on a timer.
      const { view, width, height } = this.props;
      if (!('view' in previous) || previous.width !== width || previous.height === height) return null;
      const active = getReview();
      if (!active || active.v.sc !== view.viewport() || !active.v.el.hasAttribute('data-reading-overview')) return null;
      return pin(active.v, active.bridge, .5);
    }
    if (!('fitWidth' in previous)) return null;
    const { nodeId, detail, file, fitWidth } = this.props;
    if (previous.fitWidth === fitWidth || previous.nodeId !== nodeId || previous.file !== file || previous.detail !== detail) return null;
    const view = pdfReview.view(nodeId, detail, file);
    return view ? pin(view, pdfReview) : null;
  }
  componentDidUpdate(_previous: AnchorProps, _state: unknown, restore: (() => void) | null) {
    restore?.();
  }
  render() { return null; }
}

export function HistoryView({ nodeId, detail, pdf, file, fitWidth }: WidthProps & { pdf: PDFDocumentProxy }) {
  const state = useSyncExternalStore(subscribeReview, getReview);
  const owned = state?.v.book.id === nodeId && state.v.detail === detail && state.v.book.file === file ? state : null;
  const view = owned?.v;
  const active = useRef(view);
  useLayoutEffect(() => {
    active.current = view;
    if (!view) return;
    return () => {
      active.current = undefined;
      // Allow StrictMode to mount the same view again before clearing its state.
      queueMicrotask(() => {
        if (active.current !== view && getReview()?.v === view) closePdfReview();
      });
    };
  }, [view]);
  return (
    <>
      <ReadingAnchor nodeId={nodeId} detail={detail} file={file} fitWidth={fitWidth} />
      {owned && <owned.Panel key={owned.v.book.key} s={owned} pdf={pdf} />}
    </>
  );
}
