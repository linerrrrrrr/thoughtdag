import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { buildReaderPages, type ReaderPage } from '../lib/html-material';
import { toast } from '../lib/ui-store';
import { areaStyle, cropRegion, useRegionSelection, type ClipHandler } from '../lib/use-region-selection';
import { fmt, useT } from '../i18n';

// The original view for HTML materials: sanitized pages rendered in
// same-origin, script-less iframes — the file's own styles apply, nothing
// executes, and selections are readable across the frame boundary. Decks
// stack vertically with p.N separators (the wrapper divs carry data-page,
// so the reader's jumpToPage and the selection→anchor flow both work
// unchanged); articles render as one continuous page. Clip mode mirrors
// PdfPage: a rubber band in page-fraction space; the pixels come from
// rasterizing the frame's DOM (html-to-image) since, unlike a PDF page,
// there is no ready-made canvas to crop.

export interface HtmlSelection {
  text: string;
  page: number | null;
  x: number;
  y: number;
}

export function HtmlMaterialView({ source, canvas = false, onSelect, clipMode, onClipped, baseUrl }: {
  source: string;
  canvas?: boolean;
  onSelect?: (sel: HtmlSelection | null) => void;
  clipMode?: boolean;
  onClipped?: ClipHandler;
  /** set for link snapshots: relative URLs resolve against the source page */
  baseUrl?: string;
}) {
  const t = useT();
  const [pages, setPages] = useState<ReaderPage[] | null>();

  // A managed file can change on disk while the same node and reader stay open.
  useEffect(() => {
    let dead = false;
    buildReaderPages(source, { baseUrl, embeddedOnly: canvas })
      .then((p) => { if (!dead) setPages(p); })
      .catch(() => { if (!dead) setPages(null); });
    return () => { dead = true; };
  }, [source, baseUrl, canvas]);

  if (pages === null) {
    return <p className="reader-prose text-body text-ink-muted">{t('reader.htmlNoText')}</p>;
  }
  if (!pages) {
    return (
      <div className={`flex items-center justify-center gap-2 text-control text-ink-muted ${canvas ? 'py-2' : 'h-full min-h-[200px]'}`}>
        <Loader2 size={16} strokeWidth={1.75} className="animate-spin text-accent" /> {t('reader.loading')}
      </div>
    );
  }
  return (
    <div className={canvas ? 'grid min-w-0 gap-section-gap' : 'reader-original-pages'}>
      {pages.map((p) => (
        <div key={p.page ?? 0} data-page={p.page ?? undefined} className="w-full">
          {p.page != null && (
            <div className="reader-page-caption text-meta">{fmt(t('pdfDocument.page'), { page: p.page })}</div>
          )}
          <PageFrame srcdoc={p.srcdoc} page={p.page} canvas={canvas} onSelect={onSelect} clipMode={clipMode} onClipped={onClipped} clipFailedText={t('reader.clipFailed')} />
        </div>
      ))}
    </div>
  );
}

function PageFrame({ srcdoc, page, canvas, onSelect, clipMode, onClipped, clipFailedText }: {
  srcdoc: string;
  page: number | null;
  canvas: boolean;
  onSelect?: (sel: HtmlSelection | null) => void;
  clipMode?: boolean;
  onClipped?: ClipHandler;
  clipFailedText: string;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [clipping, setClipping] = useState(false);

  const fitToColumn = useCallback((frame: HTMLIFrameElement) => {
    const idoc = frame.contentDocument;
    if (!idoc?.body || !idoc.defaultView || !frame.clientWidth) return;
    // Measure the authored width without the fit from the previous column.
    delete idoc.body.dataset.fitToColumn;
    const body = idoc.body;
    const style = idoc.defaultView.getComputedStyle(body);
    const documentWidth = body.getBoundingClientRect().left + Math.max(body.scrollWidth, body.offsetWidth)
      + (parseFloat(style.marginRight) || 0);
    const columnWidth = frame.clientWidth;
    if (documentWidth > columnWidth + 2) {
      idoc.body.style.setProperty('--document-fit-zoom', String(columnWidth / documentWidth));
      idoc.body.dataset.fitToColumn = '';
    }
    // Body scroll height is in unscaled document pixels. Reading the document
    // root here would include the old iframe height and prevent shrink-to-fit.
    const zoom = parseFloat(style.zoom) || 1;
    const bounds = body.getBoundingClientRect();
    const bottom = Math.max(bounds.bottom, bounds.top + body.scrollHeight * zoom)
      + (parseFloat(style.marginBottom) || 0) * zoom;
    setHeight(Math.max(40, Math.ceil(bottom) + 2));
  }, []);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let lastWidth = frame.clientWidth;
    const observer = new ResizeObserver(() => {
      if (lastWidth === frame.clientWidth) return;
      lastWidth = frame.clientWidth;
      fitToColumn(frame);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [fitToColumn]);

  const handleLoad = () => {
    const frame = ref.current;
    const idoc = frame?.contentDocument;
    if (!frame || !idoc?.body) return;
    fitToColumn(frame);

    if (canvas) {
      // Native text selection and ordinary scrolling belong to the document.
      // Clicks and modified wheel gestures still operate the surrounding node.
      bindCanvasPage(frame, idoc);
    }
    if (!onSelect) return;
    idoc.addEventListener('mouseup', () => {
      const sel = frame.contentWindow?.getSelection();
      // a plain click inside the page dismisses the ask bar, same as the
      // reader body (whose own mouseup never hears frame-internal clicks)
      if (!sel || sel.isCollapsed) { onSelect(null); return; }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (text.length < 2) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const fr = frame.getBoundingClientRect();
      // Frame-local coordinates do not include the reader's outer UI scale.
      const scale = frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
      onSelect({ text, page, x: fr.left + (rect.left + rect.width / 2) * scale, y: fr.top + rect.bottom * scale });
    });
  };

  const { band, regionProps } = useRegionSelection(holderRef, !!clipMode && !clipping && 'clip', (rect, screen) => {
    if (rect[2] < 0.02 || rect[3] < 0.01) return;
    const idoc = ref.current?.contentDocument;
    const overlay = holderRef.current?.querySelector('[data-clip-overlay]');
    if (!idoc?.documentElement || !overlay || !onClipped) return;
    const current = () => overlay.isConnected && ref.current?.contentDocument === idoc;
    setClipping(true);
    (async () => {
      const { toCanvas } = await import('html-to-image');
      if (!current()) return;
      const src = await toCanvas(idoc.documentElement, { pixelRatio: 2 });
      if (current()) onClipped(page ?? 1, rect, cropRegion(src, rect), screen);
    })()
      .catch(() => { if (current()) toast('error', clipFailedText); })
      .finally(() => setClipping(false));
  });

  return (
    <div ref={holderRef} className="relative">
      <iframe
        ref={ref}
        data-type-surface="native-document" sandbox="allow-same-origin"
        srcDoc={srcdoc}
        loading={canvas && page != null && page > 1 ? 'lazy' : undefined}
        onLoad={handleLoad}
        style={{ height }}
        className="w-full border-0 bg-white rounded-content"
        // aria-label, not title: a title tooltip pops on hover anywhere over
        // the page surface — reader noise
        aria-label={page != null ? `p.${page}` : 'document'}
      />
      {clipMode && (
        <div
          data-cursor="crosshair" className="absolute inset-0"
          style={{ zIndex: 6, touchAction: 'none' }}
          data-clip-overlay={page ?? 1}
          {...regionProps}
        >
          {clipping && (
            <div className="absolute top-2 right-2 flex items-center gap-1.5 text-control text-warm bg-card border border-line rounded-content px-2 py-1">
              <Loader2 size={11} strokeWidth={1.75} className="animate-spin" />
            </div>
          )}
          {band && <div className="absolute border-2 border-warm bg-warm/10 rounded-none pointer-events-none" style={areaStyle(band)} />}
        </div>
      )}
    </div>
  );
}

function bindCanvasPage(frame: HTMLIFrameElement, doc: Document) {
  // A frame has its own event tree. Reuse the node's selection, reader,
  // context menu and zoom handlers, with pointer coordinates in the canvas.
  doc.addEventListener('pointerdown', event => frame.dispatchEvent(new PointerEvent('pointerdown', event)));
  const relayMouse = (event: MouseEvent) => {
    if (event.type === 'contextmenu' && doc.getSelection()?.toString()) return;
    const bounds = frame.getBoundingClientRect();
    const scale = frame.offsetWidth ? bounds.width / frame.offsetWidth : 1;
    const accepted = frame.dispatchEvent(new MouseEvent(event.type, {
      bubbles: true, cancelable: true, view: window, detail: event.detail,
      button: event.button, buttons: event.buttons, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      altKey: event.altKey, shiftKey: event.shiftKey,
      clientX: bounds.left + event.clientX * scale, clientY: bounds.top + event.clientY * scale,
    }));
    if (!accepted || event.type === 'click' || event.type === 'auxclick') event.preventDefault();
    if (event.type === 'click' && doc.getSelection()?.isCollapsed) {
      frame.closest<HTMLElement>('.react-flow__node')?.focus({ preventScroll: true });
    }
  };
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu'] as const) doc.addEventListener(type, relayMouse);
  doc.addEventListener('wheel', event => {
    if ((event.ctrlKey || event.metaKey) && !frame.dispatchEvent(new WheelEvent('wheel', event))) event.preventDefault();
  }, { passive: false });
}
