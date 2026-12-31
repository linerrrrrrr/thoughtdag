import { useLayoutEffect, type RefObject } from 'react';
import type { Attachment } from '../types';
import { currentStructure, readingCopy } from './structure/model';
import { bandPaint, coveredInk, inkProgress, readingBand, readingEdge, readingInk, type RulerExtent } from './ruler-gradient';
import { rulerSizeDefaults, type RulerDesign } from './ruler-design';
import type { RulerLine } from './ruler-ports';

export const readingAreas = '[data-conversation-split-answer], [data-conversation-split-question], [data-conversation-split], [data-thought-body], [data-conversation-answer], .pdf-page-viewport, [data-content-body], [data-office-text-preview], [data-conversation-user-message]';

export function rulerScroller(card: Element) {
  const panes = [...card.querySelectorAll<HTMLElement>(readingAreas)].filter(el =>
    el.clientHeight && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY));
  return panes.find(el => el.hasAttribute('data-conversation-split-answer'))
    ?? panes.find(el => el.matches('[data-continuous-reading], .pdf-page-viewport, [data-document-body]'))
    ?? panes[0];
}

// Read laid-out text only when the miniature is enabled. A line is a sample,
// not an interactive mark. No text or scroll offset is retained.
export function measuredLines(root: Element, track: DOMRect, height: number): RulerLine[] {
  if (!height || !track.height) return [];
  const scale = height / track.height;
  const lines = new Map<number, { left: number; right: number; width: number }>();
  const answer = root.querySelector('[data-conversation-split-answer]');
  for (const body of root.querySelectorAll<HTMLElement>('[data-highlight-turn], [data-content-body] .markdown-body, [data-document-rich-body], [data-file-text-preview]')) {
    // A pinned question does not take part in the answer's scroll range.
    if (answer && body.closest('[data-conversation-split-question]')) continue;
    const width = body.getBoundingClientRect().width;
    if (!width) continue;
    const panes: { top: number; offset: number; ratio: number }[] = [];
    for (let el: HTMLElement | null = body; el && el !== root; el = el.parentElement) {
      if (el.scrollHeight <= el.clientHeight || !el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
      const top = (el.getBoundingClientRect().top - track.top) * scale + el.clientTop;
      panes.push({ top, offset: el.scrollTop, ratio: el.clientHeight / el.scrollHeight });
    }
    const include = (r: DOMRect) => {
      if (!r.height || r.width / width < .012) return;
      let y = (r.top + r.height / 2 - track.top) * scale;
      for (const pane of panes) y = pane.top + (y - pane.top + pane.offset) * pane.ratio;
      if (y < 0 || y > height) return;
      const key = Math.round(y);
      const line = lines.get(key);
      lines.set(key, { left: Math.min(r.left, line?.left ?? Infinity), right: Math.max(r.right, line?.right ?? 0), width });
    };
    const range = document.createRange();
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue?.trim() || node.parentElement?.closest('.katex, svg, script, style')) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) include(rect);
    }
    for (const item of body.querySelectorAll('.katex, img')) include(item.getBoundingClientRect());
  }
  return [...lines].map(([top, l]) => ({ top, length: Math.min(1, (l.right - l.left) / l.width) }));
}

export function documentLines(file: Attachment, height: number): RulerLine[] {
  if (!height) return [];
  const index = currentStructure(file);
  const pages = index?.lines;
  if (pages?.length) {
    // Use the same normalized paper coordinates as the saved section anchors.
    const count = Math.max(1, file.numPages ?? 0, pages.at(-1)!.page);
    const rows: RulerLine[] = [];
    for (const line of pages) {
      if (line.left === undefined || line.right === undefined || line.right <= line.left) continue;
      rows.push({ top: (line.page - 1 + line.y) / count * height, length: line.right - line.left });
    }
    if (rows.length) return rows;
  }
  // Older files have only the text projection, not measured page rectangles.
  const text = index?.body || readingCopy(file);
  if (!text) return [];
  const rows = text.split(/\r?\n/);
  const lengths: number[] = [];
  for (const row of rows) {
    const length = row.trim().length;
    for (let j = 0; j < length; j += 56) lengths.push(Math.min(1, (length - j) / 56));
  }
  return lengths.map((length, i) => ({ length, top: height * (i + .5) / lengths.length }));
}

export function miniatureLines(lines: RulerLine[], ticks: readonly { top: number; kind: string; stack?: { inkHeight: number } }[],
  step: number, height: number, numbered: boolean, numberSize = rulerSizeDefaults.numberSize, scale = 1) {
  step *= scale;
  const skips = new Set<number>(), groups = new Map<number, { sum: number; count: number }>();
  for (const { top, kind, stack } of ticks) {
    // A miniature line crossing the stack would look like another member.
    const labelHeight = numbered && kind === 'chapter' ? numberSize * scale : 0;
    const inkHeight = Math.max(labelHeight, stack?.inkHeight ?? 0);
    const gap = Math.max(2.8 * scale, inkHeight / 2 + 1.2 * scale);
    for (let i = Math.ceil((top - gap) / step); i <= (top + gap) / step; i++) skips.add(i);
  }
  for (const line of lines) {
    const i = Math.round(line.top / step);
    if (skips.has(i) || i < 1 || i * step > height - 2) continue;
    const g = groups.get(i) ?? { sum: 0, count: 0 };
    g.sum += line.length;
    g.count++;
    groups.set(i, g);
  }
  return [...groups].map(([i, g]) => ({ top: i * step, length: Math.max(.16, Math.min(1, g.sum / g.count * 1.12)) }));
}

/** Move the light and recolor only. Scroll must never reposition a handle. */
export function useRulerReading(ref: RefObject<HTMLDivElement | null>, design: RulerDesign, height: number,
  extent: RulerExtent, pageCount: number, scale: number, scrollport?: HTMLElement, clipStart = 0, clipEnd = height) {
  useLayoutEffect(() => {
    const rail = ref.current, card = rail?.parentElement;
    if (!rail || !card || !design.reading || !extent.active || !height) return;
    const shade = rail.querySelector<HTMLElement>('[data-reading-band]');
    if (!shade) return;
    const marks = [...rail.querySelectorAll<HTMLElement>('[data-ruler-main]')];
    const count = extent.ticks?.length ?? 0;
    let frame = 0, source: HTMLElement | undefined, signature = '';
    let band: ReturnType<typeof readingBand> | undefined;
    const clear = () => {
      shade.hidden = true;
      for (const m of marks) {
        m.style.removeProperty('--reading-ink');
        m.style.removeProperty('--reading-cut');
        m.style.removeProperty('--reading-digits');
      }
    };
    const draw = () => {
      frame = 0;
      const scroller = scrollport ?? (source?.isConnected && source.clientHeight && source.scrollHeight > source.clientHeight + 1
        ? source : rulerScroller(card));
      if (!scroller?.isConnected || scroller.scrollHeight <= scroller.clientHeight + 1) { clear(); return; }
      source = scroller;
      const dark = document.documentElement.dataset.theme === 'dark';
      const key = [scroller.scrollHeight, scroller.clientHeight, dark].join('/');
      if (!band || key !== signature) {
        signature = key;
        const visible = scroller.clientHeight / scroller.scrollHeight;
        band = readingBand(design, height, extent, count, pageCount, visible);
        shade.style.height = band.length + 'px';
        const colors = dark ? band.dark : band.light;
        shade.style.setProperty('--ruler-edge-width', readingEdge(design.nodeGap).width * scale + 'px');
        shade.style.setProperty('--ruler-edge-color', colors.edge);
        shade.style.backgroundImage = bandPaint(colors);
        shade.style.maskImage = band.mask;
      }
      const position = Math.min(1, Math.max(0, scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)));
      const start = band.at(position);
      shade.hidden = false;
      shade.style.transform = 'translateY(' + start + 'px)';
      for (const mark of marks) {
        const top = parseFloat(mark.style.top) * height / 100;
        const z = (top - start) / band.length;
        const depth = band.depth(z);
        const highlight = mark.dataset.rulerKind === 'highlight';
        const slant = design.method === 'slant';
        const edge = slant ? 100 * inkProgress(design, depth) : 0;
        const covered = edge ? coveredInk(design, dark) : '';
        // The dot uses its own radial gradient, so it samples the cut at its center.
        const ink = !slant ? readingInk(design, depth, dark)
          : highlight && design.point && edge > 50 ? covered : '';
        if (mark.style.getPropertyValue('--reading-ink') !== ink) mark.style.setProperty('--reading-ink', ink);
        // Sample the entire digit height across a shoulder. A single sample at
        // mid-height can otherwise wash out both digits at the same time.
        if (mark.dataset.rulerNumber) {
          const ramp = band;
          const fontHeight = design.numberSize * scale;
          const radius = fontHeight / (2 * ramp.length);
          let digits = '';
          if (design.method !== 'slant' && z >= -radius && z <= 1 + radius && ramp.depth(z - radius) !== ramp.depth(z + radius)) {
            const stops = Array.from({ length: 9 }, (_, i) => {
              const d = ramp.depth(z + radius * (i / 4 - 1));
              return readingInk(design, d, dark) || 'var(--ruler-base-ink)';
            });
            digits = 'linear-gradient(to bottom, ' + stops.join(',') + ')';
          }
          // At the ends, only the part of a digit inside the cue clip
          // can have the band behind it. Keep the exposed part in base ink.
          if (Math.min(top - clipStart, clipEnd - top) < fontHeight / 2 && z >= -radius && z <= 1 + radius) {
            const a = Math.max(0, .5 - (top - clipStart) / fontHeight) * 100 + '%';
            const b = Math.min(1, .5 + (clipEnd - top) / fontHeight) * 100 + '%';
            const fill = digits || (design.method === 'slant' ? 'var(--reading-cut, linear-gradient(currentColor, currentColor))'
              : 'linear-gradient(currentColor, currentColor)');
            digits = 'linear-gradient(to bottom, var(--ruler-base-ink) ' + a + ', transparent ' + a + ' ' +
              b + ', var(--ruler-base-ink) ' + b + '), ' + fill;
          }
          if (mark.style.getPropertyValue('--reading-digits') !== digits) mark.style.setProperty('--reading-digits', digits);
        }
        if (slant) {
          const cut = edge ? 'linear-gradient(' + (z < .5 ? '339' : '159') + 'deg, ' + covered + ' ' +
            edge + '%, var(--ruler-base-ink) ' + edge + '%)' : '';
          mark.style.setProperty('--reading-cut', cut);
        }
      }
    };
    const request = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const resize = new ResizeObserver(request);
    const bind = () => {
      resize.disconnect();
      for (const area of card.querySelectorAll(readingAreas)) {
        resize.observe(area);
        if (area.firstElementChild) resize.observe(area.firstElementChild);
      }
      source = undefined;
      request();
    };
    const content = new MutationObserver(events => {
      if (events.some(event => !rail.contains(event.target))) bind();
    });
    content.observe(card, { childList: true, subtree: true, characterData: true });
    const theme = new MutationObserver(request);
    theme.observe(rail, { attributes: true, subtree: true, attributeFilter: ['aria-current'] });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const scroll = (event: Event) => {
      if (scrollport && event.target !== scrollport) return;
      if (event.target instanceof HTMLElement && event.target.matches(readingAreas)) {
        source = event.target;
        request();
      }
    };
    card.addEventListener('scroll', scroll, true);
    bind();
    // Paint the current position before the first frame.
    cancelAnimationFrame(frame);
    draw();
    return () => {
      card.removeEventListener('scroll', scroll, true);
      theme.disconnect(); content.disconnect(); resize.disconnect();
      cancelAnimationFrame(frame);
      clear();
    };
  }, [ref, design, extent, height, pageCount, scale, scrollport, clipStart, clipEnd]);
}
