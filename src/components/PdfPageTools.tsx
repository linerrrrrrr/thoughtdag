import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { SlidePosition } from '../lib/office-slides';
import OfficeSheetTabs from './OfficeSheetTabs';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { fmt, useT } from '../i18n';
import { isImeComposing } from '../utils';
import type { PdfPageView } from '../lib/pdf-page-render-queue';
import { useDismissableLayer } from '../lib/use-dismissable-layer';

// The docked PDF reader scrolls its outer column under a sticky annotation bar.
// Canvas and Office previews scroll only the sheets, inside a scaled node.
function readingArea(view: PdfPageView) {
  const port = view.viewport();
  if (!(port instanceof HTMLElement) || !port.offsetHeight) return;
  const rect = port.getBoundingClientRect();
  const scale = rect.height / port.offsetHeight;
  if (!scale) return;
  const inset = view.reader ? port.querySelector('.pdf-document-controls')?.getBoundingClientRect().height ?? 0 : 0;
  const top = rect.top + inset;
  const height = port.clientHeight * scale - inset;
  return { port, scale, top, height, x: rect.left + rect.width / 2, y: top + height / 2 };
}

// Page placeholders survive bitmap eviction. Find the sheet at the reading
// position without measuring the whole document or loading any PDF pages.
function pageAt(sheets: HTMLCollection, y: number) {
  let low = 0, high = sheets.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sheets[mid].getBoundingClientRect().bottom < y) low = mid + 1;
    else high = mid;
  }
  return low + 1;
}

export default function PdfPageTools({ view, total, zoom, onZoom, slides }: {
  view: PdfPageView; total: number; zoom: number; onZoom: (percent: number) => void;
  slides?: { position: SlidePosition; doc: PDFDocumentProxy; host: HTMLElement };
}) {
  const t = useT();
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const pinnedTop = useRef<number | null>(null);
  const anchor = useRef<{ sheet: Element; x: number; y: number; atStart: boolean } | null>(null);
  const position = slides?.position;
  const thumbnails = useMemo(() => position && total > 1 ? Array.from({ length: total }, (_, i) =>
    ({ id: String(i + 1), title: fmt(t('officeDocument.slideNumber'), { n: i + 1 }) })) : undefined,
  [position, total, t]);

  const move = useCallback((number: number) => {
    setDraft(undefined);
    const area = readingArea(view);
    const sheet = area?.port.querySelector('.pdf-document-pages')?.children[number - 1];
    if (!area || !sheet) return;
    const box = sheet.getBoundingClientRect();
    const inset = Math.max(8 * area.scale, (area.height - box.height) / 2);
    area.port.scrollTop = number === 1 ? 0 : area.port.scrollTop + (box.top - area.top - inset) / area.scale;
    // Several small sheets can share a viewport, especially at the last page.
    pinnedTop.current = area.port.scrollTop;
    setPage(number);
  }, [view]);

  useLayoutEffect(() => {
    if (!position) return;
    if (position.current > total) position.select(total);
    move(position.current);
    return position.subscribe(move);
  }, [position, move, total]);

  // On a cache hit the toolbar mounts before its sibling viewport ref is attached.
  // Subscribe after both exist so restoring scroll also updates the page controls.
  useEffect(() => {
    const port = view.viewport();
    const pages = port?.querySelector('.pdf-document-pages');
    if (!port || !pages || total < 2) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      if (pinnedTop.current === port.scrollTop) return;
      pinnedTop.current = null;
      const area = readingArea(view);
      if (!area) return;
      const next = port.scrollTop <= 0 ? 1 : port.scrollTop + port.clientHeight >= port.scrollHeight - 1
        ? total : pageAt(pages.children, area.y);
      setPage(next);
      position?.select(next, move);
    };
    const schedule = () => { frame ||= requestAnimationFrame(read); };
    const resize = new ResizeObserver(() => {
      if (position && pinnedTop.current !== null) move(position.current);
      else schedule();
    });
    resize.observe(port);
    resize.observe(pages);
    port.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      port.removeEventListener('scroll', schedule);
    };
  }, [view, total, move, position]);

  function jump(number: number) {
    setDraft(undefined);
    if (!Number.isInteger(number) || number < 1 || number > total) return;
    move(number);
    position?.select(number, move);
  }

  function changeZoom(percent: number) {
    if (percent === zoom) return;
    const area = readingArea(view);
    const sheet = area?.port.querySelector('.pdf-document-pages')?.children[page - 1];
    if (!area || !sheet) return;
    const rect = sheet.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const fraction = (area.y - rect.top) / rect.height;
    anchor.current = { sheet, x: (area.x - rect.left) / rect.width, y: fraction < 0 || fraction > 1 ? .5 : fraction,
      atStart: page === 1 && area.port.scrollTop === 0 };
    onZoom(percent);
  }
  useLayoutEffect(() => {
    const point = anchor.current;
    anchor.current = null;
    if (!point) return;
    const area = readingArea(view);
    if (!area) return;
    const rect = point.sheet.getBoundingClientRect();
    area.port.scrollLeft += (rect.left + point.x * rect.width - area.x) / area.scale;
    area.port.scrollTop = point.atStart ? 0 : area.port.scrollTop + (rect.top + point.y * rect.height - area.y) / area.scale;
    pinnedTop.current = area.port.scrollTop;
  }, [zoom, view]);

  useDismissableLayer({ open: draft !== undefined, refs: [field], restoreFocus: false, dismissOnFocusOutside: true,
    onDismiss: () => { setDraft(undefined); field.current?.blur(); } });
  return <><div className="pdf-page-tools text-meta" role="group" aria-label={t('structure.pageTools')} data-pdf-page-tools
    onMouseUp={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <button type="button" data-page-prev aria-label={t('structure.pagePrev')} disabled={page <= 1}
      onClick={() => jump(page - 1)}><ChevronLeft size={13} /></button>
    <input ref={field} data-editor="field" data-page-jump inputMode="numeric" aria-label={t('structure.pageJump')}
      style={{ width: Math.max(2, String(total).length) + 'ch' }} value={draft ?? page}
      onChange={event => setDraft(event.target.value)}
      onFocus={event => { setDraft(String(page)); event.currentTarget.select(); }}
      onKeyDown={event => {
        if (isImeComposing(event) || event.key !== 'Enter') return;
        event.preventDefault();
        jump(Number(draft));
        event.currentTarget.blur();
      }} />
    <span className="text-ink-faint">/ {total}</span>
    <button type="button" data-page-next aria-label={t('structure.pageNext')} disabled={page >= total}
      onClick={() => jump(page + 1)}><ChevronRight size={13} /></button>
    <span className="pdf-page-divider" aria-hidden />
    <button type="button" data-page-minus aria-label={t('structure.zoomOut')} disabled={zoom <= 50}
      onClick={() => changeZoom(zoom - 25)}><Minus size={13} /></button>
    <button type="button" data-page-reset data-zoomed={zoom !== 100 || undefined} aria-label={t('structure.resetZoom')} data-tooltip={t('structure.resetZoom')}
      onClick={() => changeZoom(100)}>{zoom}%</button>
    <button type="button" data-page-plus aria-label={t('structure.zoomIn')} disabled={zoom >= 300}
      onClick={() => changeZoom(zoom + 25)}><Plus size={13} /></button>
  </div>
    {slides && thumbnails && createPortal(<OfficeSheetTabs slides={slides.doc} sheets={thumbnails} activeId={String(page)}
      onSelect={id => jump(Number(id))} />, slides.host)}
  </>;
}
