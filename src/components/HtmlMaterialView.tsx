import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2 } from 'lucide-react';
import { buildReaderPages, type ReaderPage } from '../lib/html-material';
import { readHtmlImages } from '../lib/managed-document-file';
import { hasCanvasFileHost } from '../lib/canvas-file-layout';
import { useProjects } from '../store/projects';
import { paintHtmlHighlights } from '../lib/html-highlights';
import { useAppearance } from '../lib/appearance';
import { attachmentHighlights, conversationHighlights } from '../lib/highlight-match';
import { canHighlightText, useTextHighlighter } from '../lib/use-text-highlighter';
import { handleDismissableLayerKeyDown } from '../lib/use-dismissable-layer';
import { canvasHistoryCommand } from '../lib/canvas-shortcuts';
import { useStore } from '../store';
import { isViewerMode } from '../lib/viewer';
import type { Highlight } from '../types';
import HighlighterButton from './ui/HighlighterButton';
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
  range: Range;
  page: number | null;
  x: number;
  y: number;
}

type PagePen = Pick<ReturnType<typeof useTextHighlighter>, 'active' | 'markPageSelection'>;

export function HtmlMaterialView({ source, canvas = false, onSelect, clipMode, onClipped, baseUrl,
  nodeId, attachmentId, actionsHost, highlighter }: {
  source: string;
  canvas?: boolean;
  nodeId?: string;
  attachmentId?: string;
  actionsHost?: HTMLElement | null;
  highlighter?: PagePen;
  onSelect?: (sel: HtmlSelection | null) => void;
  clipMode?: boolean;
  onClipped?: ClipHandler;
  /** set for link snapshots: relative URLs resolve against the source page */
  baseUrl?: string;
}) {
  const t = useT();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const data = useStore(state => nodeId ? state.nodes.find(node => node.id === nodeId)?.data : undefined);
  const canvasId = useProjects(state => state.activeId);
  const attachment = data?.attachments?.find(a => a.id === attachmentId && a.content === source);
  const path = attachment?.treePath, revision = attachment?.nodeFileRevision;
  const readImages = useMemo(() => {
    if (baseUrl || isViewerMode || !canvasId || !nodeId || !attachmentId || !path || !revision || !hasCanvasFileHost()) return;
    return (paths: string[]) => readHtmlImages(canvasId, {
      op: 'treeHtmlImages', nodeId, attachmentId, path, revision, paths,
    });
  }, [baseUrl, canvasId, nodeId, attachmentId, path, revision]);
  const [loaded, setLoaded] = useState<{ source: string; baseUrl?: string; readImages: typeof readImages; pages: ReaderPage[] | null }>();
  const pages = loaded?.source === source && loaded.baseUrl === baseUrl && loaded.readImages === readImages ? loaded.pages : undefined;
  const highlights = useMemo(() => attachmentId && data ? attachmentHighlights(data, attachmentId)
    : conversationHighlights(data?.highlights, 'response'), [data, attachmentId]);
  const canMark = !!(canvas && actionsHost && data && canHighlightText(data) && pages?.length && !isViewerMode);
  const canvasPen = useTextHighlighter({ nodeId, materialTurn: 'response', scopeKey: source, surfaceRef, enabled: canMark });
  const pen = canvas ? canvasPen : highlighter;

  // A managed file can change on disk while the same node and reader stay open.
  useEffect(() => {
    let dead = false;
    buildReaderPages(source, { baseUrl, embeddedOnly: canvas || !!readImages, readImages })
      .then(pages => { if (!dead) setLoaded({ source, baseUrl, readImages, pages }); })
      .catch(() => { if (!dead) setLoaded({ source, baseUrl, readImages, pages: null }); });
    return () => { dead = true; };
  }, [source, baseUrl, canvas, readImages]);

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
    <div ref={surfaceRef} data-html-pages data-html-node={nodeId} data-html-revision={revision}
      className={canvas ? 'grid min-w-0 gap-section-gap' : 'reader-original-pages'}>
      {canMark && actionsHost && createPortal(
        <span data-type-surface="portal" data-html-pen className="contents">
          <HighlighterButton buttonRef={canvasPen.buttonRef} active={canvasPen.active} onClick={() => canvasPen.toggle()} />
        </span>, actionsHost)}
      {pages.map((p) => (
        <div key={p.page ?? 0} data-page={p.page ?? undefined} className="w-full">
          {p.page != null && (
            <div className="reader-page-caption text-meta">{fmt(t('pdfDocument.page'), { page: p.page })}</div>
          )}
          <PageFrame srcdoc={p.srcdoc} images={p.images} page={p.page} canvas={canvas} attachmentId={attachmentId}
            highlights={highlights} pen={pen} onSelect={onSelect} clipMode={clipMode} onClipped={onClipped} clipFailedText={t('reader.clipFailed')} />
        </div>
      ))}
    </div>
  );
}

function PageFrame({ srcdoc, images, page, canvas, attachmentId, highlights, pen, onSelect, clipMode, onClipped, clipFailedText }: ReaderPage & {
  canvas: boolean;
  attachmentId?: string;
  highlights: Highlight[];
  pen?: PagePen;
  onSelect?: (sel: HtmlSelection | null) => void;
  clipMode?: boolean;
  onClipped?: ClipHandler;
  clipFailedText: string;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLIFrameElement>(null);
  const [pageDocument, setPageDocument] = useState<Document>();
  const [height, setHeight] = useState(120);
  const [rendered, setRendered] = useState({ width: 0, height: 0 });
  const theme = useAppearance(state => highlights.length ? state.resolved : undefined);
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
      // Committing a new height and laying out the frame can be a frame
      // apart. A ruler jump into the placeholder would be clamped to zero.
      setRendered({ width: frame.clientWidth, height: frame.offsetHeight });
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
    if (!frame || !idoc?.body || idoc.URL !== 'about:srcdoc') return;
    const pending: Promise<void>[] = [];
    if (images) {
      for (const img of idoc.querySelectorAll<HTMLImageElement>('img[data-tdag-image]')) {
        const url = images[Number(img.dataset.tdagImage)];
        if (!url || !/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(url)) continue;
        // Wait for intrinsic dimensions, without forcing off-screen figures
        // to decode into full bitmaps just to measure the page.
        pending.push(new Promise<void>(resolve => {
          img.onload = img.onerror = () => { img.onload = img.onerror = null; resolve(); };
        }));
        img.loading = 'eager';
        img.src = url;
      }
    }
    fitToColumn(frame);
    if (pending.length) {
      void Promise.all(pending).then(() => {
        if (ref.current?.contentDocument !== idoc) return;
        fitToColumn(frame);
        setPageDocument(idoc);
      });
    } else setPageDocument(idoc);

    if (canvas) {
      // Native text selection and ordinary scrolling belong to the document.
      // Clicks and modified wheel gestures still operate the surrounding node.
      bindCanvasPage(frame, idoc);
    }
  };

  useLayoutEffect(() => {
    // A responsive article can replace the visible passage at a breakpoint.
    // Its document is also a separate CSS context from the application theme.
    if (pageDocument) return paintHtmlHighlights(pageDocument, highlights);
  }, [pageDocument, highlights, rendered.width, theme]);

  useLayoutEffect(() => {
    pageDocument?.documentElement.toggleAttribute('data-tdag-pen', !!pen?.active);
  }, [pageDocument, pen?.active]);

  // Frame listeners must follow the current tool without reloading the page.
  const onPageMouseUp = useEffectEvent((event: MouseEvent) => {
    const frame = ref.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc || doc !== event.currentTarget || event.button !== 0 || clipMode) return;
    if ((event.target as Element | null)?.closest?.('input, button, textarea, select, option')) return;
    if (pen?.active) return pen.markPageSelection(doc);
    if (!onSelect || isViewerMode) return;
    const sel = doc.getSelection();
    const text = sel?.toString().replace(/\s+/g, ' ').trim();
    if (!sel || sel.rangeCount !== 1 || !text || text.length < 2) { onSelect(null); return; }
    const range = sel.getRangeAt(0).cloneRange();
    const rect = range.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    // Frame-local coordinates do not include the reader's outer UI scale.
    const scale = frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
    onSelect({ text, range, page, x: fr.left + (rect.left + rect.width / 2) * scale, y: fr.top + rect.bottom * scale });
  });
  useLayoutEffect(() => {
    if (!pageDocument) return;
    const mouseUp = (event: MouseEvent) => onPageMouseUp(event);
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleDismissableLayerKeyDown(event);
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !canvasHistoryCommand(event)) return;
      const target = pageDocument.activeElement;
      if (target?.closest('input, textarea, select, [contenteditable]')) return;
      // Keep native editing and copying in the frame. Canvas history belongs
      // to the same keyboard route as the rest of the node.
      if (!ref.current?.dispatchEvent(new KeyboardEvent('keydown', event))) event.preventDefault();
    };
    pageDocument.addEventListener('mouseup', mouseUp);
    pageDocument.addEventListener('keydown', keyDown);
    return () => {
      pageDocument.removeEventListener('mouseup', mouseUp);
      pageDocument.removeEventListener('keydown', keyDown);
    };
  }, [pageDocument]);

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
        data-html-material data-reading-attachment={attachmentId}
        data-html-loaded={(!!pageDocument && Math.abs(height - rendered.height) <= 1) || undefined}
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
    if (doc.documentElement.hasAttribute('data-tdag-pen') && (event.type === 'click' || event.type === 'dblclick')) {
      event.preventDefault();
      return;
    }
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
