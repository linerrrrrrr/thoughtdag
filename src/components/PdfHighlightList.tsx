import { useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Eraser } from 'lucide-react';
import type { PdfAnnotation } from '../types';
import { fmt, useT } from '../i18n';
import { revealMountedPdfHighlight } from '../lib/highlight-navigation';
import { overviewRulerMarks, type OverviewRulerMark } from '../lib/overview-ruler';
import { officeHighlightQuotes, type PdfHighlightEntry } from '../lib/pdf-highlight-index';
import { pdfInkGroups } from '../lib/pdf-mark';
import { useUiStore } from '../lib/ui-store';
import { useHighlightBranches, usePassageLayout } from '../lib/use-highlight-list';
import { useStore } from '../store';
import { HighlightBranchLink } from './HighlightBranchLink';
import { HighlightExcerpt } from './NodeHighlightsSection';

export interface OfficeHighlightSource {
  nativeMarks: OverviewRulerMark[];
  onLocateNative: (mark: OverviewRulerMark) => void;
}

export default function PdfHighlightList({ id, nodeId, attachmentId, entries, onFold, office, canMark }: {
  id: string; nodeId: string; attachmentId: string; entries: PdfHighlightEntry[]; onFold: () => void;
  office?: OfficeHighlightSource & { doc: PDFDocumentProxy; onErase?: (mark: PdfAnnotation) => void };
  canMark: boolean;
}) {
  const t = useT();
  const branches = useHighlightBranches(nodeId, !office, attachmentId);
  const doc = office?.doc;
  const [resolved, setResolved] = useState(0);
  // A reopened canvas contains coordinates only. Resolve quotes lazily for
  // the pages actually marked, without painting or mounting offscreen pages.
  useEffect(() => {
    if (!doc) return;
    const missing = entries.filter(({ mark }) => !officeHighlightQuotes.has(mark));
    if (!missing.length) return;
    let stopped = false;
    const read = async () => {
      const { pageQuotes } = await import('../lib/pdf-native-highlights');
      let page = 0;
      let quote: Awaited<ReturnType<typeof pageQuotes>> | undefined;
      for (const { mark } of missing) {
        if (stopped) return;
        if (mark.page !== page) {
          page = mark.page;
          quote = await doc.getPage(page).then(p => pageQuotes(p)).catch(() => undefined);
          if (stopped) return;
        }
        if (quote) {
          const resolve = quote;
          officeHighlightQuotes.set(mark, mark.rects.map(rect => resolve(rect)).filter(Boolean).join(' '));
        }
      }
      if (!stopped) setResolved(value => value + 1);
    };
    void read().catch(() => { /* An area label still gives access to the original location. */ });
    return () => { stopped = true; };
  }, [doc, entries]);
  const layout = useMemo(() => [entries, office?.nativeMarks, resolved], [entries, office?.nativeMarks, resolved]);
  const list = usePassageLayout(true, layout, branches);

  // A card and its reader can show the same file together. Pair only the
  // matching annotation, without changing the PDF ink or its hit area.
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const doc = element.ownerDocument;
    const card = '.react-flow__node[data-id="' + CSS.escape(nodeId) + '"]';
    const reader = '[data-reader-source="' + CSS.escape(nodeId) + '"]';
    const revision = element.closest<HTMLElement>('[data-office-preview-revision]')?.dataset.officePreviewRevision;
    const file = (revision ? '[data-office-preview-revision="' + CSS.escape(revision) + '"] ' : '')
      + '[data-pdf-document="' + CSS.escape(attachmentId) + '"]';
    let paired: Element[] = [];
    const clear = () => {
      for (const el of paired) el.removeAttribute('data-highlight-paired');
      paired = [];
    };
    const pair = (event: Event) => {
      const row = event.target instanceof Element && event.target.closest<HTMLElement>('[data-pdf-highlight-row]');
      if (!row || (event instanceof PointerEvent && event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
      clear();
      if (event.type === 'pointerout' || event.type === 'focusout') return;
      const n = row.dataset.pdfHighlightRow;
      const marks = ':is([data-pdf-highlight-pin="' + n + '"],[data-pdf-highlight-ink="' + n + '"],[data-pdf-highlight-row="' + n + '"])';
      const ruler = '[data-attachment-id="' + CSS.escape(attachmentId) + '"][data-pdf-highlight-number="' + n + '"]';
      paired = [...doc.querySelectorAll(':is(' + card + ',' + reader + ') ' + file + ' ' + marks + ',' + card + ' ' + ruler)];
      for (const el of paired) el.setAttribute('data-highlight-paired', '');
    };
    const events = ['pointerover', 'pointerout', 'focusin', 'focusout'];
    for (const name of events) element.addEventListener(name, pair);
    return () => {
      for (const name of events) element.removeEventListener(name, pair);
      clear();
    };
  }, [list, nodeId, attachmentId, entries]);

  const locate = ({ mark, rect }: PdfHighlightEntry) => {
    const host = list.current?.closest<HTMLElement>('[data-pdf-document]');
    if (!host) return;
    if (office) {
      // A projection has a synthetic PDF id. Never open it as a canvas file.
      const groups = pdfInkGroups(entries.filter(item => item.mark.page === mark.page).map(item => item.mark));
      const anchor = groups.find(group => group.includes(mark))?.[0];
      onFold();
      revealMountedPdfHighlight(host, { id: mark.id, documentMarkId: mark.id, pdfAnchorId: anchor?.id,
        fraction: (mark.page - 1 + rect[1]) / office.doc.numPages, text: '', attachmentId, page: mark.page, pdfRect: rect });
      return;
    }
    const data = useStore.getState().nodes.find(node => node.id === nodeId)?.data;
    if (!data) return;
    const rulerMark = overviewRulerMarks(data).find(item => item.attachmentId === attachmentId
      && item.documentMarkId === mark.id && item.pdfRect);
    const ui = useUiStore.getState();
    // Delegate to the existing reader when docked. It handles deferred page
    // layout, duplicate PDF layers and switching back to the original view.
    const compact = host.classList.contains('pdf-document-compact');
    const openReader = () => ui.setReaderNodeId(nodeId, { attachmentId, page: mark.page, rulerMark });
    if (!rulerMark || (compact && ui.readerNodeId === nodeId)) return openReader();
    const reveal = () => {
      if (host.isConnected && !revealMountedPdfHighlight(host, rulerMark)) openReader();
    };
    // On a minimum-height card the list and the page share one line of space.
    if (compact && (host.querySelector('.pdf-page-viewport')?.clientHeight ?? 0) < 48) {
      onFold();
      host.querySelector<HTMLButtonElement>('[data-pdf-highlight-toggle]')?.focus({ preventScroll: true });
      requestAnimationFrame(reveal);
    } else reveal();
  };

  return <ul id={id} ref={list} className="node-highlight-list nowheel" data-pdf-highlight-list
    data-export-omit aria-label={t('highlight.title')}>
    {!entries.length && !office?.nativeMarks.length && <li className="text-control text-ink-muted" data-empty-highlights>
      {t(canMark ? 'pdfDocument.emptyHighlights' : 'pdfDocument.noHighlights')}
    </li>}
    {entries.map((entry, i) => {
      const { mark } = entry;
      const number = i + 1;
      const locateLabel = fmt(t('pdfDocument.locateHighlight'), { page: mark.page });
      return <li key={mark.id} className="node-highlight-item" data-pdf-highlight-row={number}>
        <span className="node-highlight-number" aria-hidden>{String(number).padStart(2, '0')}</span>
        <HighlightExcerpt number={number} text={mark.text?.trim() || officeHighlightQuotes.get(mark) || mark.comment?.trim() || t('overviewRuler.area')}
          onLocate={() => locate(entry)} locateLabel={locateLabel} />
        {branches.has(mark.id) && <HighlightBranchLink targets={branches.get(mark.id)} number={number} />}
        <button type="button" className="text-meta tabular-nums text-ink-muted" data-pdf-highlight-page={mark.page}
          aria-label={locateLabel} onClick={event => { event.stopPropagation(); locate(entry); }}>
          {fmt(t('pdfDocument.page'), { page: mark.page })}
        </button>
        {office?.onErase && <button type="button" className="text-ink-muted" data-office-erase-highlight
          aria-label={t('highlight.erase') + ' ' + number} data-tooltip={t('officeDocument.eraseHint')}
          onClick={event => { event.stopPropagation(); office.onErase?.(mark); }}><Eraser size={14} /></button>}
      </li>;
    })}
    {office?.nativeMarks.map((mark, i) => {
      const number = entries.length + i + 1;
      const locate = () => { onFold(); office.onLocateNative(mark); };
      return <li key={mark.id} className="node-highlight-item" data-office-native-highlight>
        <span className="node-highlight-number" aria-hidden>{String(number).padStart(2, '0')}</span>
        <HighlightExcerpt number={number} text={mark.text} onLocate={locate} locateLabel={t('officeDocument.locateNativeHighlight')} />
        <button type="button" className="text-meta text-ink-muted" data-office-locate-native
          data-tooltip={t('officeDocument.locateNativeHighlight')} onClick={locate}>{t('officeDocument.nativeHighlight')}</button>
      </li>;
    })}
  </ul>;
}
