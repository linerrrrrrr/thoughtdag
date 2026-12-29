import { useEffect } from 'react';
import { fmt, useT } from '../i18n';
import { revealMountedPdfHighlight } from '../lib/highlight-navigation';
import { overviewRulerMarks } from '../lib/overview-ruler';
import type { PdfHighlightEntry } from '../lib/pdf-highlight-index';
import { useUiStore } from '../lib/ui-store';
import { useHighlightBranches, usePassageLayout } from '../lib/use-highlight-list';
import { useStore } from '../store';
import { HighlightBranchLink } from './HighlightBranchLink';
import { HighlightExcerpt } from './NodeHighlightsSection';

export default function PdfHighlightList({ id, nodeId, attachmentId, entries, onFold }: {
  id: string; nodeId: string; attachmentId: string; entries: PdfHighlightEntry[]; onFold: () => void;
}) {
  const t = useT();
  const branches = useHighlightBranches(nodeId, true, attachmentId);
  const list = usePassageLayout(true, entries, branches);

  // A card and its reader can show the same file together. Pair only the
  // matching annotation, without changing the PDF ink or its hit area.
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const doc = element.ownerDocument;
    const card = '.react-flow__node[data-id="' + CSS.escape(nodeId) + '"]';
    const reader = '[data-reader-source="' + CSS.escape(nodeId) + '"]';
    const file = '[data-pdf-document="' + CSS.escape(attachmentId) + '"]';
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

  const locate = ({ mark }: PdfHighlightEntry) => {
    const host = list.current?.closest<HTMLElement>('[data-pdf-document]');
    const data = useStore.getState().nodes.find(node => node.id === nodeId)?.data;
    if (!host || !data) return;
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
    {entries.map((entry, i) => {
      const { mark } = entry;
      const number = i + 1;
      const locateLabel = fmt(t('pdfDocument.locateHighlight'), { page: mark.page });
      return <li key={mark.id} className="node-highlight-item" data-pdf-highlight-row={number}>
        <span className="node-highlight-number" aria-hidden>{String(number).padStart(2, '0')}</span>
        <HighlightExcerpt number={number} text={mark.text?.trim() || mark.comment?.trim() || t('overviewRuler.area')}
          onLocate={() => locate(entry)} locateLabel={locateLabel} />
        {branches.has(mark.id) && <HighlightBranchLink targets={branches.get(mark.id)} number={number} />}
        <button type="button" className="text-meta tabular-nums text-ink-muted" data-pdf-highlight-page={mark.page}
          aria-label={locateLabel} onClick={event => { event.stopPropagation(); locate(entry); }}>
          {fmt(t('pdfDocument.page'), { page: mark.page })}
        </button>
      </li>;
    })}
  </ul>;
}
