import { useLayoutEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pdfStackScale } from '../../lib/material-content-height';
import type { Run } from '../../lib/structure/allocation';
import { ReadingSurface, rowAt, type SourceLine, type PageBox } from '../../lib/structure/surface';
import Overview from '../structure/DocumentOverview';
import '../structure/ReadingPane.css';
import type { ReviewView } from './review';
import type { Palette } from './palette';
import type { HeatModel } from './summary.mjs';
import { color } from './useHeat';
type SourceRow = Omit<SourceLine, 'paragraph'>;
interface Layout {
  pages: PageBox[];
  width: number;
  height: number;
  room: number;
  extent: number;
  unitsPerScrollPixel: number;
  font: string;
}
const bounds = (el: Element) => el.getBoundingClientRect();

// Fetch just the nearby pages. Hover previews use the reader's current PDF proxy and bitmap cache.
const pdfRows = new WeakMap<PDFDocumentProxy, Map<number, SourceRow[]>>();
async function sourceRows(pdf: PDFDocumentProxy, p: number, signal: AbortSignal): Promise<SourceRow[]> {
  let cache = pdfRows.get(pdf);
  if (!cache) {
    cache = new Map();
    pdfRows.set(pdf, cache);
  }
  const saved = cache.get(p);
  if (saved) return saved;
  const page = await pdf.getPage(p);
  signal.throwIfAborted();
  const viewport = page.getViewport({ scale: 1 }),
    w = viewport.width,
    h = viewport.height;
  const { items } = await page.getTextContent();
  signal.throwIfAborted();
  let n = 0;
  const rows: SourceRow[] = [];
  for (const item of items) {
    if (!('str' in item)) continue;
    const text = item.str.replace(/\s+/gu, '');
    if (!text) continue;
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const left = x / w,
      right = (x + item.width) / w;
    const top = (y - item.height * 0.87) / h,
      bottom = (y + item.height * 0.13) / h;
    const last = rows.at(-1);
    if (last && Math.abs(last.top - top) < 0.002 && left >= last.right - 0.006 && left - last.right < 0.04) {
      last.text += text;
      last.right = right;
      last.end += text.length;
    } else if (right > left && bottom > top)
      rows.push({ text, start: n, end: n + text.length, left, right, top, bottom, page: p });
    n += text.length;
  }
  rows.sort((a, b) => a.top - b.top);
  cache.set(p, rows);
  return rows;
}
function measure(v: ReviewView, rail: number): Layout | undefined {
  const shell = v.el.querySelector<HTMLElement>('.pdf-document-controls'),
    container = v.view.querySelector<HTMLElement>('.pdf-document-pages');
  if (!shell || !container) return;
  // Sheets use native document coordinates. The overview lives in the toolbar,
  // whose CSS zoom can differ from the paper's, even on the initial canvas fit.
  const unitsPerScrollPixel = (v.sc.currentCSSZoom || 1) / (shell.currentCSSZoom || 1);
  const paperScale = pdfStackScale(container);
  const factor = paperScale / unitsPerScrollPixel;
  const pages: PageBox[] = [];
  const first = container.firstElementChild?.querySelector('[data-pdf-page]');
  if (!first || factor <= 0) return;
  // Include the paper padding but exclude the sticky controls.
  const edge = bounds(shell).bottom;
  const top = edge - v.sc.scrollTop * paperScale;
  for (const wrap of container.children) {
    const page = wrap.querySelector('[data-pdf-page]') || wrap;
    const box = bounds(page);
    pages.push({ number: pages.length + 1, top: (box.top - top) / factor, bottom: (box.bottom - top) / factor });
  }
  const width = bounds(first).width / factor;
  const inset = (edge - bounds(v.sc).top) / factor;
  const height = v.sc.clientHeight * unitsPerScrollPixel - inset;
  const room = shell.clientWidth - rail;
  if (!(width > 0 && height > 0 && room > 0)) return;
  const extent = v.sc.scrollHeight * unitsPerScrollPixel - inset;
  return { pages, width, height, room, extent, unitsPerScrollPixel, font: getComputedStyle(shell).font };
}
type Overlay = { model: HeatModel; config: Palette };
function build(layout: Layout, rows: Map<number, SourceRow[]>, overlay: Overlay | null, name: string) {
  const { pages, width } = layout;
  const lines: SourceLine[] = [],
    colors = new Map<string, string>(),
    bands: Run[] = [],
    nodes = new Map<string, { title: string }>([['source', { title: name }]]);
  let offset = 0;
  for (const page of pages) {
    const p = page.number;
    const source = rows.get(p);
    const list = source?.length
      ? source
      : [{ start: 0, end: 1, text: '', left: 0.1, right: 0.1, top: 0.49, bottom: 0.51, page: p }];
    const spans = overlay?.model.pages.get(p);
    for (const row of list) {
      const start = offset,
        end = start + Math.max(row.text.length, 1);
      const top = page.top + (page.bottom - page.top) * row.top;
      const bottom = page.top + (page.bottom - page.top) * row.bottom;
      lines.push({
        ...row,
        start,
        end,
        top,
        bottom,
        left: row.left * width,
        right: row.right * width,
        paragraph: lines.length,
      });
      offset = end + 1;
      if (!overlay || !spans?.length || !row.text) {
        bands.push({ start, end, id: 'source' });
        continue;
      }
      let a = start;
      const append = (b: number, value: number) => {
        if (b <= a) return;
        const id = String(bands.length);
        bands.push({ start: a, end: b, id });
        if (value) colors.set(id, color(value, overlay.model, overlay.config, true));
        nodes.set(id, { title: name });
        a = b;
      };
      for (const span of spans) {
        if (span.end <= row.start) continue;
        if (span.start >= row.end) break;
        append(start + Math.max(0, span.start - row.start), 0);
        append(start + Math.min(row.end, span.end) - row.start, span.value);
      }
      append(end, 0);
    }
  }
  const view = new ReadingSurface(lines, pages, width, layout.extent, layout.font);
  return { view, scene: { bands, colors, tree: { nodes } } };
}
export function HeatMap({
  v,
  pdf,
  rail,
  model,
  config,
}: {
  v: ReviewView;
  pdf: PDFDocumentProxy;
  rail: number;
  model: HeatModel | null;
  config: Palette;
}) {
  const [layout, size] = useState<Layout>();
  const [scrollTop, move] = useState(0);
  const [rows, update] = useState(new Map<number, SourceRow[]>());
  useLayoutEffect(() => {
    let resize = 0;
    const read = () => move(v.sc.scrollTop);
    const update = () => {
      resize = 0;
      const data = measure(v, rail);
      if (data) size(data);
      read();
    };
    const queue = () => {
      if (!resize) resize = requestAnimationFrame(update);
    };
    const ro = new ResizeObserver(queue);
    for (const el of [
      v.sc,
      v.view,
      v.el.querySelector<HTMLElement>('.pdf-document-controls'),
      v.view.querySelector('.pdf-document-pages'),
    ])
      if (el) ro.observe(el);
    v.sc.addEventListener('scroll', read);
    update();
    return () => {
      ro.disconnect();
      cancelAnimationFrame(resize);
      v.sc.removeEventListener('scroll', read);
    };
  }, [v, rail]);
  const n = pdf.numPages;
  const visible = !!layout;
  const scroll = scrollTop * (layout?.unitsPerScrollPixel ?? 1);
  const middle = layout ? rowAt(layout.pages, scroll + layout.height / 2) + 1 : 1;
  const center = n <= 12 ? 1 : Math.floor((middle - 1) / 4) * 4 + 1;
  useLayoutEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    const a = n <= 12 ? 1 : Math.max(1, center - 12);
    const b = n <= 12 ? n : Math.min(n, center + 12);
    const desired = Array.from({ length: b - a + 1 }, (_, i) => i + a).sort(
      (a, b) => Math.abs(a - center) - Math.abs(b - center),
    );
    // Keep overlapping pages visible while the next batch of text is loading.
    const next = new Map<number, SourceRow[]>();
    const cache = pdfRows.get(pdf);
    for (const p of desired) {
      const saved = cache?.get(p);
      if (saved) next.set(p, saved);
    }
    async function pump() {
      let loaded = 0;
      for (const p of desired) {
        if (signal.aborted) return;
        if (next.has(p)) continue;
        try {
          next.set(p, await sourceRows(pdf, p, signal));
        } catch {
          continue;
        }
        loaded++;
        if (!signal.aborted && (next.size === 1 || loaded % 6 === 0)) update(new Map(next));
      }
      if (!signal.aborted) update(next);
    }
    pump();
    return () => controller.abort();
  }, [pdf, n, center, visible]);
  const overlay = useMemo(() => model ? { model, config } : null, [model, config]);
  const data = useMemo(
    () => layout && build(layout, rows, overlay, v.book.source.name),
    [layout, rows, overlay, v],
  );
  if (!data || !layout) return null;
  const { height, room } = layout;
  const go = (y: number) => {
    v.sc.scrollTo({ top: y / layout.unitsPerScrollPixel, behavior: 'instant' });
    move(v.sc.scrollTop);
  };
  return (
    <div
      className="hist-map st-reader nowheel nopan nodrag"
      data-heat-map=""
      data-paper="true"
      style={{ height }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Overview
        {...data}
        width={rail}
        height={height}
        scroll={Math.min(scroll, Math.max(0, data.view.height - height))}
        room={room}
        pdf={pdf}
        disabled={false}
        scrollPort={v.sc}
        onScroll={go}
      />
    </div>
  );
}
