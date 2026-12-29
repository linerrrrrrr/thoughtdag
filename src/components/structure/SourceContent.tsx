import { memo, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fmt, useT } from '../../i18n';
import { UI_SCALE, browserZoom } from '../../lib/ui-scale';
import { cachedBitmap, pageBitmapKey, requestBitmap, thumbnailWidth } from '../../lib/structure/page-bitmap';
import type { Passage } from '../../lib/structure/model';
import { boundary, boundaryPath, clamp, coveragePath, pointAt, rowAt, type PageBox, type ReadingSurface } from '../../lib/structure/surface';
import type { Scene } from './scene';
import { MarkdownSource, type Measurement } from './MarkdownSource';

export type PdfSource = PDFDocumentProxy | null | undefined;

interface SliceProps { view: ReadingSurface; pdf: PdfSource; top: number; height: number }

const liveThumbnails = new Map<string, HTMLCanvasElement>();

function subscribeToDensity(update: () => void) {
  window.addEventListener('resize', update);
  return () => window.removeEventListener('resize', update);
}

function pixelDensity() {
  return UI_SCALE * browserZoom.getState() * Math.max(2, window.devicePixelRatio);
}

function TextRows({ view, top, height, fallback = false }: Omit<SliceProps, 'pdf'> & { fallback?: boolean }) {
  const rows = view.lines.slice(rowAt(view.lines, top), rowAt(view.lines, top + height - .01) + 1);
  return <>{rows.map(row => <span className="st-text-row" key={row.start} data-text-start={row.start} data-heading={row.heading}
    style={{ top: row.top, left: row.left, lineHeight: (row.bottom - row.top) + 'px',
      ...(fallback && { width: view.width - row.left, height: row.bottom - row.top }) }}>{row.text}</span>)}</>;
}

const OriginalPage = memo(function OriginalPage({ pdf, view, page, size, projected, thumbnailScale, origin = 0, peek = false, moving = false }:
  Pick<SliceProps, 'pdf' | 'view'> & { page: PageBox; size: number; projected: boolean;
    thumbnailScale?: number; origin?: number; peek?: boolean; moving?: boolean }) {
  const t = useT(), canvas = useRef<HTMLCanvasElement>(null);
  const [failed, fail] = useState(false);
  const thumbnail = thumbnailScale !== undefined;
  const { number, top, bottom } = page, height = bottom - top;
  useEffect(() => {
    const target = canvas.current;
    if (!target || !pdf) return;
    const key = pageBitmapKey(pdf, number, projected);
    const resizing = target.hasAttribute('width');
    if (!thumbnail && target.dataset.complete && target.width >= size * .93 && target.width <= size * 1.25) return;
    delete target.dataset.complete;
    let stopped = false, cancel: (() => void) | undefined;
    function paint(source: HTMLCanvasElement) {
      if (stopped || !target) return;
      if (source.width < size * .93 && target.hasAttribute('width') && target.width >= source.width) return;
      target.width = Math.min(size, source.width);
      target.height = Math.round(source.height * target.width / source.width);
      target.getContext('2d', { alpha: false })!.drawImage(source, 0, 0, target.width, target.height);
      if (source.width >= size * .93) target.dataset.complete = 'true';
      if (thumbnail) liveThumbnails.set(key, target);
    }
    const saved = cachedBitmap(key) ?? liveThumbnails.get(key);
    if (saved) {
      paint(saved);
    }
    function request() {
      if (!pdf) return;
      // A page outside the local strip may have no thumbnail yet.
      cancel = requestBitmap({ key, pdf, number, projected, size: moving ? thumbnailWidth : size,
        thumbnail: thumbnail || moving, peek, paint, fail: () => fail(true) });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!target.dataset.complete) {
      // Keep existing pixels while a divider or zoom control is moving.
      // Hover uses the rail's live thumbnail until the pointer has settled.
      if (moving) {
        if (!saved && !resizing) timer = setTimeout(request, 50);
      } else if (resizing && !peek && !thumbnail) timer = setTimeout(request, 100);
      else request();
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
      cancel?.();
      if (thumbnail && liveThumbnails.get(key) === target) liveThumbnails.delete(key);
    };
  }, [pdf, number, size, thumbnail, projected, peek, moving]);
  if (thumbnail) return failed ? null : <canvas ref={canvas} className="st-paper-page"
    style={{ top: (top - origin) * thumbnailScale, height: height * thumbnailScale }}
    data-page-thumbnail={number} aria-hidden="true" />;
  if (pdf === null || failed) return <>
    <TextRows view={view} top={top} height={height} fallback />
    <small className="st-page-error" style={{ top }}>{t('structure.retryPdf')}</small>
  </>;
  return <canvas ref={canvas} className="st-paper-page" style={{ top, height }} data-page-canvas={number}
    aria-label={fmt(t('structure.page'), { n: number })} />;
});

export function SourceContent({ pdf, view, top, height, markdown, measure, thumbnailScale, projected = false, peekWidth, moving }: SliceProps & {
  markdown?: Measurement['source']; measure?: (result: Measurement) => void; thumbnailScale?: number;
  projected?: boolean; peekWidth?: number; moving?: boolean;
}) {
  const density = useSyncExternalStore(subscribeToDensity, pixelDensity, () => 2);
  const start = rowAt(view.pages, top), end = rowAt(view.pages, top + height);
  const id = pdf?.loadingTask.docId + '/' + Number(projected) + '/';
  if (thumbnailScale) return <div className="st-map-pages">
    {view.pages.slice(start, end + 1).map(page => <OriginalPage key={id + page.number} size={thumbnailWidth}
      origin={top} {...{ page, pdf, view, projected, thumbnailScale }} />)}
  </div>;
  const size = Math.ceil(clamp((peekWidth ?? view.width) * density, 960, 2640));
  return <div className="st-paper-content" data-type-surface="native-document" style={{ width: view.width, height: view.height, '--st-source-scale': view.textScale ?? 1 } as CSSProperties}>
    {markdown ? <MarkdownSource source={markdown} measure={measure} />
      : view.pages.length ? view.pages.slice(start, end + 1).map(page => <OriginalPage key={id + page.number}
        {...{ page, pdf, view, projected, size, moving }} peek={peekWidth !== undefined} />)
      : <TextRows view={view} top={top} height={height} />}
  </div>;
}

function searchRects(view: ReadingSurface, range: Passage, top: number) {
  const first = pointAt(view, range.start), last = pointAt(view, range.end, true);
  const start = rowAt(view.lines, first.y);
  return view.lines.slice(start, start + 50).filter(line => line.start < range.end && line.end > range.start).map(row => {
    const left = row.start > range.start ? row.left : first.x;
    const right = row.end < range.end ? row.right : last.x;
    return <rect key={row.start} x={left} y={row.top - top} width={Math.max(3, right - left)} height={row.bottom - row.top}
      fill="var(--color-trace)" opacity=".36" rx="2" />;
  });
}

export function Coverage({ scene, view, top, height, hot, match, inset }: Omit<SliceProps, 'pdf'> & {
  scene: Scene; hot?: string; match?: Passage; inset: number;
}) {
  const items = [];
  const scale = view.pages.length ? 'paper' : 'text';
  for (const band of scene.bands) {
    const start = boundary(view, band.start), end = boundary(view, band.end);
    if (end.bottom <= top || start.top >= top + height) continue;
    const color = scene.colors.get(band.id);
    const d = coveragePath(view, band, top, height, inset);
    const cut = !!scene.cut && scene.cut.id === band.id;
    items.push({ ...band, d, color, cut, edge: start });
  }
  return <svg className="st-coverage" aria-hidden="true" style={{ top, width: view.width, height }} data-surface={scale}>
    <g className="st-band-fill">
      {items.map(item => item.color && <path key={item.start} d={item.d} data-cover={item.id} fill={item.color}
        fillOpacity={item.cut ? 1 : .625} />)}
    </g>
    {items.map(({ start, id, edge, color, d, cut }) => <g key={start}>
      {edge.bottom >= top && start > 0 && <path d={boundaryPath(edge, view, top, height, inset)}
        stroke={color ?? 'var(--color-line-strong)'} strokeWidth="1" opacity=".52" fill="none" />}
      {hot && hot === id && !cut && <path d={d} fill={color} opacity=".06" />}
      {cut && <path d={d} data-cut-area fill="none" stroke={color} strokeWidth="1.3" strokeDasharray="4 3" />}
    </g>)}
    {match && searchRects(view, match, top)}
  </svg>;
}

export function PassageHighlight({ view, at, top }: { view: ReadingSurface; at: number; top: number }) {
  const line = view.lines[rowAt(view.lines, at)];
  if (!line) return null;
  const h = clamp(line.bottom - line.top, 4, Math.max(22, view.width * .08));
  return <i className="st-peek-line" style={{ height: h, top: at - top - h / 2 }} />;
}
