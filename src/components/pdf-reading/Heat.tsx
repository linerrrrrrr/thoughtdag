import { useLayoutEffect, useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Run } from '../../lib/structure/allocation';
import { ReadingSurface, type SourceLine, type PageBox } from '../../lib/structure/surface';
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
  shell: HTMLElement;
  font: string;
}
const bounds = (el: Element) => el.getBoundingClientRect();

// Fetch just the nearby pages. Hover previews use the reader's current PDF proxy and bitmap cache.
const pdfRows = new WeakMap<PDFDocumentProxy, Map<number, Promise<SourceRow[]>>>();
async function sourceRows(pdf: PDFDocumentProxy, p: number): Promise<SourceRow[]> {
  let cache = pdfRows.get(pdf);
  if (!cache) {
    cache = new Map();
    pdfRows.set(pdf, cache);
  }
  if (!cache.has(p))
    cache.set(
      p,
      (async () => {
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: 1 }),
          w = viewport.width,
          h = viewport.height;
        const { items } = await page.getTextContent();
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
        return rows.sort((a, b) => a.top - b.top);
      })(),
    );
  try {
    return await cache.get(p)!;
  } catch (error) {
    cache.delete(p);
    throw error;
  }
}
const basePage = (v: ReviewView, i: number) =>
  v.view.querySelector('.pdf-document-pages')?.children[i]?.querySelector('[data-pdf-page]');
function measure(v: ReviewView, rail: number): Layout | undefined {
  const shell = v.el.querySelector<HTMLElement>('.pdf-document-controls'),
    container = v.view.querySelector('.pdf-document-pages');
  if (!shell?.offsetWidth || !container?.children.length) return;
  const factor = bounds(shell).width / shell.offsetWidth;
  const pages: PageBox[] = [];
  const first = basePage(v, 0);
  if (!first || factor <= 0) return;
  const top = bounds(first).top;
  for (const wrap of container.children) {
    const page = wrap.querySelector('[data-pdf-page]') || wrap;
    const box = bounds(page);
    pages.push({ number: pages.length + 1, top: (box.top - top) / factor, bottom: (box.bottom - top) / factor });
  }
  const width = bounds(first).width / factor;
  const height = (bounds(v.sc).bottom - bounds(shell).bottom) / factor;
  const room = shell.clientWidth - rail;
  if (!(width > 0 && height > 0 && room > 0)) return;
  return { pages, width, height, room, shell, font: getComputedStyle(shell).font };
}
function build(layout: Layout, rows: Map<number, SourceRow[]>, model: HeatModel, config: Palette, name: string) {
  const { pages, width } = layout;
  const lines: SourceLine[] = [],
    colors = new Map<string, string>(),
    bands: Run[] = [],
    nodes = new Map<string, { title: string }>();
  let offset = 0;
  for (const page of pages) {
    const p = page.number;
    const source = rows.get(p);
    const list = source?.length
      ? source
      : [{ start: 0, end: 1, text: '', left: 0.1, right: 0.1, top: 0.49, bottom: 0.51, page: p }];
    const spans = model.pages.get(p) || [];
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
      let a = start;
      const append = (b: number, value: number) => {
        if (b <= a) return;
        const id = String(bands.length);
        bands.push({ start: a, end: b, id });
        if (value) colors.set(id, color(value, model, config, true));
        nodes.set(id, { title: name });
        a = b;
      };
      if (row.text)
        for (const span of spans) {
          if (span.end <= row.start) continue;
          if (span.start >= row.end) break;
          append(start + Math.max(0, span.start - row.start), 0);
          append(start + Math.min(row.end, span.end) - row.start, span.value);
        }
      append(end, 0);
      offset = end + 1;
    }
  }
  const view = new ReadingSurface(lines, pages, width, pages.at(-1)!.bottom, layout.font);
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
  model: HeatModel;
  config: Palette;
}) {
  const [layout, size] = useState<Layout>();
  const [scroll, move] = useState(0);
  const [rows, update] = useState(new Map<number, SourceRow[]>());
  useLayoutEffect(() => {
    let raf = 0,
      resize = 0;
    const read = () => {
      raf = 0;
      const head = basePage(v, 0),
        shell = v.el.querySelector<HTMLElement>('.pdf-document-controls');
      if (head && shell && bounds(shell).width > 0)
        move(Math.max(0, ((bounds(shell).bottom - bounds(head).top) * shell.offsetWidth) / bounds(shell).width));
    };
    const listen = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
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
    v.sc.addEventListener('scroll', listen);
    update();
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(resize);
      v.sc.removeEventListener('scroll', listen);
    };
  }, [v, rail]);
  const n = pdf.numPages;
  const visible = !!layout;
  const middle = layout ? Math.min(n, Math.round((scroll / layout.pages.at(-1)!.bottom) * n) + 1) : 1;
  const center = n <= 12 ? 1 : Math.floor((middle - 1) / 4) * 4 + 1;
  useEffect(() => {
    let live = true;
    if (!visible) return;
    const a = n <= 12 ? 1 : Math.max(1, center - 12);
    const b = n <= 12 ? n : Math.min(n, center + 12);
    const desired = Array.from({ length: b - a + 1 }, (_, i) => i + a).sort(
      (a, b) => Math.abs(a - center) - Math.abs(b - center),
    );
    const next = new Map<number, SourceRow[]>();
    async function pump() {
      for (const p of desired) {
        if (!live) return;
        try {
          next.set(p, await sourceRows(pdf, p));
        } catch {
          continue;
        }
        if (live && (next.size === 1 || next.size % 6 === 0)) update(new Map(next));
      }
      if (live) update(next);
    }
    pump();
    return () => {
      live = false;
    };
  }, [pdf, n, center, visible]);
  const data = useMemo(
    () => layout && build(layout, rows, model, config, v.book.source.name),
    [layout, rows, model, config, v],
  );
  if (!data || !layout) return null;
  const { height, room } = layout;
  const go = (y: number) => {
    const first = basePage(v, 0);
    if (!first) return;
    const shell = layout.shell;
    v.sc.scrollBy(0, y + ((bounds(first).top - bounds(shell).bottom) * shell.offsetWidth) / bounds(shell).width);
  };
  return (
    <div
      className="hist-map st-reader nowheel nopan nodrag"
      data-heat-map=""
      data-paper="true"
      style={{ height }}
      onWheel={(e) => {
        e.stopPropagation();
        v.sc.scrollBy(0, e.deltaY);
      }}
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
        onScroll={go}
      />
    </div>
  );
}
