import { useLayoutEffect } from 'react';
import type { ReviewBridge, ReviewView } from './review';
import { colorAt, type Palette } from './palette';
import { intensity, type HeatModel, type HeatSegment } from './summary.mjs';
interface Mark {
  x: number;
  y: number;
  w: number;
  h: number;
  value: number;
}
const bounds = (el: Element) => el.getBoundingClientRect();
export const color = (value: number, model: HeatModel, config: Palette, map = false) =>
  colorAt(intensity(value, model), config, map);
const pct = (n: number) => Math.round(n * 100000) / 1000 + '%';
const prepared = new WeakMap<
  ReturnType<ReviewBridge['indexPage']>,
  { runs: HeatSegment[]; width: number; height: number; items: Mark[] }
>();
function bodyOffset(text: string, n: number, high: boolean) {
  if (!/\s/u.test(text)) return n;
  let i = 0,
    j = 0;
  while (i < text.length && j < n) {
    if (!/\s/u.test(text[i])) j++;
    i++;
  }
  if (!high) while (i < text.length && /\s/u.test(text[i])) i++;
  return i;
}
function pageRects(adapter: ReviewBridge, layer: HTMLElement, paper: HTMLElement, runs: HeatSegment[]): Mark[] {
  const idx = adapter.indexPage(layer);
  const box = bounds(paper);
  if (!box.width || !idx.spans.length) return [];
  const memo = prepared.get(idx);
  if (memo?.runs === runs && memo.width === box.width && memo.height === box.height) return memo.items;
  const items: Mark[] = [],
    range = document.createRange();
  let pos = 0;
  for (const { node, start } of idx.spans) {
    const text = node.data,
      end = start + text.replace(/\s+/gu, '').length;
    while (pos < runs.length && runs[pos].end <= start) pos++;
    if (pos >= runs.length) break;
    for (let k = pos; k < runs.length && runs[k].start < end; k++) {
      const run = runs[k];
      const a = bodyOffset(text, Math.max(0, run.start - start), false);
      const b = bodyOffset(text, Math.min(end, run.end) - start, true);
      if (b <= a) continue;
      range.setStart(node, a);
      range.setEnd(node, b);
      for (const r of range.getClientRects()) {
        if (r.width <= 0 || r.height <= 0) continue;
        const x = (r.left - box.left) / box.width,
          y = (r.top - box.top) / box.height,
          w = r.width / box.width,
          h = r.height / box.height;
        const last = items.at(-1);
        if (
          last &&
          last.value === run.value &&
          Math.abs(last.y - y) < h * 0.12 &&
          Math.abs(last.h - h) < h * 0.18 &&
          Math.abs(last.x + last.w - x) < h * 0.2
        ) {
          last.w = x + w - last.x;
        } else items.push({ x, y, w, h, value: run.value });
      }
    }
  }
  prepared.set(idx, { runs, width: box.width, height: box.height, items });
  return items;
}
export function useHeat(v: ReviewView, adapter: ReviewBridge, model: HeatModel | null, config: Palette, en: boolean) {
  useLayoutEffect(() => {
    if (!model) return;
    const view = v.view,
      cache = new Map<HTMLElement, { items: Mark[]; hits: Mark[]; el: HTMLDivElement }>();
    // Keep text as the native pointer target. Hit-test the already measured
    // rectangles on just the hovered page, then use the shared tooltip layer.
    let hover: Element | null = null;
    let probe = 0;
    const clearHover = () => {
      cancelAnimationFrame(probe);
      probe = 0;
      hover?.dispatchEvent(new MouseEvent('mouseout'));
      hover = null;
    };
    const track = (event: PointerEvent) => {
      cancelAnimationFrame(probe);
      const { target, buttons, pointerType, clientX, clientY } = event;
      if (buttons || pointerType !== 'mouse' || !(target instanceof Element) ||
          target.closest('button,a,input,[data-tooltip]')) return clearHover();
      probe = requestAnimationFrame(() => {
        probe = 0;
        const layer = target.closest('[data-pdf-page]')?.querySelector<HTMLElement>('.tdag-textlayer');
        const page = layer && cache.get(layer);
        if (!page?.el.isConnected) return clearHover();
        const box = bounds(page.el);
        const x = (clientX - box.left) / box.width;
        const y = (clientY - box.top) / box.height;
        let next: Element | null = null;
        for (let i = page.hits.length - 1; i >= 0; i--) {
          const r = page.hits[i];
          if (y < r.y || y > r.y + r.h || x < r.x || x > r.x + r.w) continue;
          next = page.el.children.item(i);
          break;
        }
        if (next !== hover) clearHover();
        hover = next;
        hover?.dispatchEvent(new MouseEvent('mouseover', { clientX, clientY }));
      });
    };
    const remove = (el: HTMLElement) => {
      if (hover && el.contains(hover)) clearHover();
      el.remove();
    };
    let refresh = 0;
    const paint = () => {
      refresh = 0;
      const present = new Set<HTMLElement>();
      for (const layer of view.querySelectorAll<HTMLElement>('.tdag-textlayer')) {
        const paper = layer.closest<HTMLElement>('[data-pdf-page]');
        if (!paper) continue;
        const page = Number(paper.dataset.page);
        const runs = model.pages.get(page);
        const fallback = [...model.rects.values()].filter((r) => r.p === page);
        if (!runs?.length && !fallback.length) continue;
        const items = runs?.length ? pageRects(adapter, layer, paper, runs) : [];
        const prev = cache.get(layer);
        present.add(layer);
        if (prev && prev.items === items && prev.el.isConnected) continue;
        if (prev) remove(prev.el);
        const el = document.createElement('div');
        const hits: Mark[] = [];
        el.setAttribute('data-heat-layer', String(page));
        el.setAttribute('aria-hidden', 'true');
        const mark = (rect: Mark) => {
          const { x, y, w, h, value } = rect;
          hits.push(rect);
          const i = document.createElement('i');
          Object.assign(i.style, {
            left: pct(x),
            top: pct(y),
            width: pct(w),
            height: pct(h),
            background: color(value, model, config),
          });
          i.dataset.value = String(+value.toFixed(5));
          const amount =
            value < 0.1
              ? Math.max(1, Math.round(value * 1000)) + (en ? ' ms' : ' 毫秒')
              : Number(value.toFixed(2)) + (en ? ' s' : ' 秒');
          i.dataset.tooltip = model.time ? amount + (en ? ' per character' : ' / 字') : value + (en ? ' selections' : ' 次');
          el.append(i);
        };
        for (const r of items) mark(r);
        for (const { a, b, value } of fallback) {
          for (const box of JSON.stringify(a) === JSON.stringify(b) ? [a] : [a, b]) {
            if (!box) continue;
            const [x, y, w, h] = box.map((x) => x / 10000);
            mark({ x, y, w, h, value });
          }
        }
        if (el.childElementCount) {
          paper.append(el);
          cache.set(layer, { items, hits, el });
        }
      }
      for (const [layer, entry] of cache)
        if (!present.has(layer)) {
          remove(entry.el);
          cache.delete(layer);
        }
    };
    const queue = () => {
      if (!refresh) refresh = requestAnimationFrame(paint);
    };
    const mo = new MutationObserver((events) => {
      if (
        events.some((e) =>
          [...e.addedNodes, ...e.removedNodes].some((n) => !(n instanceof Element) || !n.hasAttribute('data-heat-layer')),
        )
      )
        queue();
    });
    mo.observe(view, { childList: true, subtree: true });
    const ro = new ResizeObserver(queue);
    ro.observe(view);
    const pages = view.querySelector('.pdf-document-pages');
    if (pages) ro.observe(pages);
    view.addEventListener('pointermove', track);
    view.addEventListener('pointerleave', clearHover);
    view.addEventListener('pointerdown', clearHover, true);
    v.sc.addEventListener('scroll', clearHover);
    paint();
    return () => {
      view.removeEventListener('pointermove', track);
      view.removeEventListener('pointerleave', clearHover);
      view.removeEventListener('pointerdown', clearHover, true);
      v.sc.removeEventListener('scroll', clearHover);
      clearHover();
      cancelAnimationFrame(refresh);
      mo.disconnect();
      ro.disconnect();
      for (const { el } of cache.values()) el.remove();
    };
  }, [v, model, config, adapter, en]);
}
