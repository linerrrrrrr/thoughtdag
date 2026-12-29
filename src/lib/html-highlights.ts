import type { Highlight as PassageMark } from '../types';
import type { OverviewRulerMark } from './overview-ruler';
import { highlightedTextRuns, indexHighlightedPassages, insideCodeBlock } from './highlight-navigation';

export function focusedHtmlPage(surface?: HTMLElement | null) {
  const frame = document.activeElement;
  if (frame instanceof HTMLIFrameElement && frame.hasAttribute('data-html-material')
    && (surface === undefined || surface?.contains(frame))) return frame.contentDocument;
}

/** Save a relative fallback, never raw HTML, frame coordinates or a live Range. */
export function htmlAnchor(frame: HTMLIFrameElement, range: Range) {
  const page = Number(frame.closest<HTMLElement>('[data-page]')?.dataset.page) || undefined;
  const count = page ? frame.closest('[data-html-pages]')?.childElementCount || 1 : 1;
  const rect = range.getBoundingClientRect();
  const y = (rect.top + rect.height / 2) / Math.max(1, frame.clientHeight);
  return { page, fraction: Math.min(1, Math.max(0, ((page ?? 1) - 1 + y) / count)) };
}

// Original pages are scriptless. Reuse the reading index across pen strokes
// until the frame is replaced or its responsive layout changes.
const pageIndices = new WeakMap<HTMLElement, { width: number; find: ReturnType<typeof indexHighlightedPassages> }>();

function pageIndex(body: HTMLElement) {
  const view = body.ownerDocument.defaultView;
  if (!view?.CSS?.highlights || !view.Highlight || !view.frameElement?.hasAttribute('data-html-material')) {
    return indexHighlightedPassages([body], true);
  }
  const width = view.innerWidth;
  const cached = pageIndices.get(body);
  if (cached?.width === width) return cached.find;
  const find = indexHighlightedPassages([body], true);
  pageIndices.set(body, { width, find });
  return find;
}

function* pageRanges(body: HTMLElement, marks: readonly Pick<PassageMark, 'text' | 'codeBlock'>[]) {
  if (!marks.length) return;
  const find = pageIndex(body);
  for (const mark of marks) {
    for (const range of find(mark.text)) {
      const root = range.commonAncestorContainer;
      const element = root.nodeType === Node.ELEMENT_NODE ? root as Element : root.parentElement;
      if (element && insideCodeBlock(range, element) === !!mark.codeBlock) yield range;
    }
  }
}

export function findHtmlHighlight(body: HTMLElement, mark: OverviewRulerMark) {
  if (mark.htmlAnchor?.occurrence !== undefined) {
    let index = mark.htmlAnchor.occurrence;
    for (const range of pageIndex(body)(mark.text)) if (index-- === 0) return range;
    return;
  }
  for (const range of pageRanges(body, [mark])) return range;
}

/** Jump within the owning scroller. Frame-local coordinates omit canvas zoom
 * and the outer UI scale. Return undefined while page layout is pending. */
export function revealHtmlHighlight(host: Element, mark: OverviewRulerMark): boolean | undefined {
  if (!mark.htmlAnchor) return false;
  const frames = host.querySelectorAll<HTMLIFrameElement>('iframe[data-html-material]');
  if (!frames.length) return;
  for (const frame of frames) {
    if (frame.dataset.readingAttachment !== mark.attachmentId) continue;
    // Earlier slides must have their final height to locate a later page.
    if (!frame.hasAttribute('data-html-loaded')) return;
    const page = Number(frame.closest<HTMLElement>('[data-page]')?.dataset.page) || undefined;
    if (page !== mark.htmlAnchor.page) continue;
    const doc = frame.contentDocument;
    const scroller = frame.closest<HTMLElement>('[data-content-body], [data-reader-body]');
    if (!doc?.body || !scroller?.clientHeight || !frame.offsetWidth) return;
    const frameBox = frame.getBoundingClientRect(), box = scroller.getBoundingClientRect();
    let best: Range | undefined, distance = Infinity;
    if (mark.htmlAnchor.occurrence !== undefined) best = findHtmlHighlight(doc.body, mark);
    else for (const range of pageRanges(doc.body, [mark])) {
      const delta = Math.abs(htmlAnchor(frame, range).fraction - mark.htmlAnchor.fraction);
      if (delta < distance) { best = range; distance = delta; }
    }
    if (!best) return false;
    const rect = best.getBoundingClientRect();
    const y = (frameBox.top - box.top) * scroller.offsetHeight / box.height + rect.top + rect.height / 2;
    scroller.scrollTop += y - scroller.clientHeight / 2;
    const view = doc.defaultView;
    if (view?.CSS?.highlights && view.Highlight) {
      const registry = view.CSS.highlights, focus = new view.Highlight(best);
      registry.set('ruler-destination', focus);
      window.setTimeout(() => {
        if (registry.get('ruler-destination') === focus) registry.delete('ruler-destination');
      }, 1500);
    }
    return true;
  }
  return false;
}

/** Custom highlights leave the original DOM, author styles, selection and
 * layout intact. Each frame owns its own HighlightRegistry and Range objects. */
export function paintHtmlHighlights(doc: Document, marks: readonly PassageMark[]) {
  if (!marks.length) return;
  const view = doc.defaultView;
  const ranges = pageRanges(doc.body, marks);
  if (!view?.CSS?.highlights || !view.Highlight) return wrapHtmlRanges(ranges);
  const ink = new view.Highlight();
  for (const range of ranges) ink.add(range);
  const theme = getComputedStyle(document.documentElement);
  doc.documentElement.style.setProperty('--tdag-ink', theme.getPropertyValue('--color-amber-100'));
  doc.documentElement.style.setProperty('--tdag-ink-text', theme.getPropertyValue('--color-amber-800'));
  const registry = view.CSS.highlights;
  registry.set('thoughtdag-ink', ink);
  return () => { registry.delete('thoughtdag-ink'); };
}

/** DOM-to-image clones omit custom highlights. Snapshot the ink before the
 * async rasterization so neither the live page nor its selection is edited. */
export function htmlInkOverlay(body: HTMLElement, width: number, height: number) {
  const view = body.ownerDocument.defaultView;
  const ink = view?.CSS?.highlights?.get('thoughtdag-ink');
  if (!view || !ink?.size || !width || !height) return;
  const origin = body.getBoundingClientRect();
  const shape = new Path2D();
  for (const range of ink) {
    if (!(range instanceof view.Range)) continue;
    for (const rect of range.getClientRects()) {
      shape.rect(rect.left - origin.left, rect.top - origin.top - view.scrollY, rect.width, rect.height);
    }
  }
  const color = getComputedStyle(document.documentElement).getPropertyValue('--color-trace');
  return (canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(canvas.width / width, canvas.height / height);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.fill(shape);
    ctx.restore();
  };
}

/** Static exports and older renderers cannot paint a HighlightRegistry.
 * Split only the affected text runs. Leave the author's own marks alone. */
export function markHtmlCopy(body: HTMLElement, marks: readonly PassageMark[]) {
  wrapHtmlRanges(pageRanges(body, marks));
}

function wrapHtmlRanges(ranges: Iterable<Range>) {
  const spans = new Map<Text, [number, number][]>();
  for (const range of ranges) {
    for (const { text, from, to } of highlightedTextRuns(range)) {
      if (!spans.has(text)) spans.set(text, []);
      spans.get(text)!.push([from, to]);
    }
  }
  const added: HTMLElement[] = [];
  for (const [text, offsets] of spans) {
    // A later mark can surround an earlier one on both sides. Merge before
    // splitting so neither tail is lost, then preserve offsets by going back.
    const merged: [number, number][] = [];
    for (const [start, end] of offsets.sort((a, b) => a[0] - b[0])) {
      const last = merged.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    for (const [start, end] of merged.reverse()) {
      if (end < text.length) text.splitText(end);
      const part = text.splitText(start);
      const mark = text.ownerDocument.createElement('mark');
      mark.className = 'highlight-mark';
      mark.style.cssText = 'all:unset!important;background-color:Mark!important;color:MarkText!important';
      part.replaceWith(mark);
      mark.append(part);
      added.push(mark);
    }
  }
  return () => {
    const parents = new Set(added.map(mark => mark.parentNode));
    for (const mark of added) mark.replaceWith(...mark.childNodes);
    for (const parent of parents) parent?.normalize();
  };
}
