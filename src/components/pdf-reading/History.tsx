import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChartNoAxesColumn, Check } from 'lucide-react';
import { useI18n } from '../../i18n';
import { closePdfReview, getReview, openPdfReview, setReviewPanel, subscribeReview } from './review';

interface EntryProps {
  nodeId: string;
  detail?: boolean;
  file?: string;
}
export function HistoryEntry({ nodeId, detail = false, file }: EntryProps) {
  const en = useI18n((s) => s.lang === 'en');
  const state = useSyncExternalStore(subscribeReview, getReview);
  const selected =
    !!state?.panel && state.v.book.id === nodeId && state.v.detail === detail && (!file || state.v.book.file === file);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={selected}
      data-reading-entry={nodeId}
      data-review-entry=""
      onClick={() => (selected ? setReviewPanel(false) : void openPdfReview(nodeId, detail, file))}
    >
      <ChartNoAxesColumn size={16} strokeWidth={1.75} />
      {en ? 'Reading activity' : '阅读记录'}
      {selected && <Check size={16} strokeWidth={1.75} />}
    </button>
  );
}

export function HistoryView({ nodeId, detail, pdf, file }: Required<EntryProps> & { pdf: PDFDocumentProxy }) {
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
  if (!owned) return null;
  const ReviewPanel = owned.Panel;
  return <ReviewPanel key={owned.v.book.key} s={owned} pdf={pdf} />;
}
