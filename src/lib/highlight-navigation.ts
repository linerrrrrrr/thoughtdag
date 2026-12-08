import type { OverviewRulerMark } from './overview-ruler';
import { findPdfChapterPassage } from './pdf-chapter-navigation';
import { validDocumentTextOffset } from './document-anchor-offset';

const BLOCK = /^(?:P|DIV|BLOCKQUOTE|LI|PRE|TABLE|TR|TD|TH|H[1-6]|BR)$/;
const excludedPassageElements = 'script, style, button, .katex-mathml, [hidden]';

function indexScope(scope: HTMLElement, includePre: boolean) {
  const pieces: string[] = [];
  const chunks: { node: Text; start: number; end: number }[] = [];
  let length = 0;
  const append = (value: string) => { pieces.push(value); length += value.length; };
  const walk = (node: Node, code: boolean) => {
    if (node instanceof Text) {
      const start = length;
      append(node.data);
      if (!code && length > start) chunks.push({ node, start, end: length });
    } else if (node instanceof Element) {
      if (node.matches(excludedPassageElements)) return;
      const block = BLOCK.test(node.tagName);
      if (block) append(' ');
      for (const child of node.childNodes) walk(child, code || (!includePre && node.tagName === 'PRE'));
      if (block) append(' ');
    }
  };
  walk(scope, false);
  return { content: pieces.join(''), chunks };
}

/** Index one snapshot of the reading DOM. Each lookup may span inline nodes
 * and blocks within a scope. Occurrences follow the supplied scope order. */
export function indexHighlightedPassages(scopes: Iterable<HTMLElement>, options: { includePre?: boolean } = {}): (text: string) => Iterable<Range> {
  const sections = Array.from(scopes, scope => indexScope(scope, !!options.includePre));
  return function* (text) {
    const words = text.trim().split(/\s+/);
    if (!words[0]) return;
    const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const search = new RegExp(pattern, 'g');
    for (const { content, chunks } of sections) {
      search.lastIndex = 0;
      let chunk = 0;
      for (let match = search.exec(content); match; match = search.exec(content)) {
        const start = match.index, end = start + match[0].length;
        while (chunk < chunks.length && chunks[chunk].end <= start) chunk++;
        const first = chunks[chunk];
        if (!first || first.start >= end) continue;
        let last = chunk;
        while (last + 1 < chunks.length && chunks[last + 1].start < end) last++;
        const range = first.node.ownerDocument.createRange();
        range.setStart(first.node, Math.max(0, start - first.start));
        range.setEnd(chunks[last].node, Math.min(chunks[last].node.length, end - chunks[last].start));
        yield range;
      }
    }
  };
}

export function findHighlightedPassage(scopes: Iterable<HTMLElement>, text: string, occurrence = 0): Range | null {
  for (const range of indexHighlightedPassages(scopes)(text)) {
    if (occurrence-- === 0) return range;
  }
  return null;
}

/** The DOM between two passage endpoints can contain controls, duplicate math,
 * or a code block. Native rich-document formatting can explicitly mark code. */
export function highlightedTextRuns(range: Range, nativeFormatting: boolean) {
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const excluded = nativeFormatting ? excludedPassageElements : `pre, ${excludedPassageElements}`;
  const runs: { text: Text; from: number; to: number }[] = [];
  for (let node: Node | null = root instanceof Text ? root : walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!range.intersectsNode(text) || text.parentElement?.closest(excluded)) continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    if (from < to) runs.push({ text, from, to });
  }
  return runs;
}

/** Move only the local reading viewport. DOM rects use screen pixels, while
 * scrollTop/Left use CSS layout units even on a zoomed canvas. */
export function revealHighlight(scroller: HTMLElement, target: Range | Element, nativeFormatting = false): void {
  centerHighlight(scroller, target);
  showDestination(target, nativeFormatting);
}

function centerHighlight(scroller: HTMLElement, target: Range | Element) {
  const viewport = scroller.getBoundingClientRect();
  const rect = target instanceof Range
    ? Array.from(target.getClientRects()).find(line => line.width > 0 && line.height > 0)
    : target.getBoundingClientRect();
  if (!rect || !viewport.height || !viewport.width || !scroller.offsetHeight || !scroller.offsetWidth) return;
  const scaleY = viewport.height / scroller.offsetHeight;
  const scaleX = viewport.width / scroller.offsetWidth;
  const top = (rect.top - viewport.top) / scaleY - scroller.clientTop;
  const left = (rect.left - viewport.left) / scaleX - scroller.clientLeft;
  scroller.scrollTop += top + rect.height / scaleY / 2 - scroller.clientHeight / 2;
  if (left < 0 || left + rect.width / scaleX > scroller.clientWidth) {
    scroller.scrollLeft += left + rect.width / scaleX / 2 - scroller.clientWidth / 2;
  }
}

let clearFeedback: (() => void) | undefined;
function showDestination(target: Range | Element, nativeFormatting = false, onClear?: () => void) {
  clearFeedback?.();
  let clear: () => void;
  if (target instanceof Range) {
    if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined') return;
    const highlight = new Highlight();
    for (const { text, from, to } of highlightedTextRuns(target, nativeFormatting)) {
      const fragment = text.ownerDocument.createRange();
      fragment.setStart(text, from);
      fragment.setEnd(text, to);
      highlight.add(fragment);
    }
    CSS.highlights.set('ruler-destination', highlight);
    clear = () => CSS.highlights.delete('ruler-destination');
  } else {
    target.setAttribute('data-ruler-destination', '');
    clear = () => target.removeAttribute('data-ruler-destination');
  }
  const timer = window.setTimeout(() => clearFeedback?.(), 1500);
  clearFeedback = () => { window.clearTimeout(timer); onClear?.(); clear(); clearFeedback = undefined; };
}

/** A distant page has an estimated height until scrolling brings it into view.
 * Center its mark again when the reader measures the actual page. */
export function revealMountedPdfHighlight(host: HTMLElement, mark: OverviewRulerMark): boolean {
  if (!mark.attachmentId || (!mark.documentMarkId && !mark.documentAnchor) || !mark.page) return false;
  const selector = `[data-pdf-document="${CSS.escape(mark.attachmentId)}"]`;
  const pdf = host.matches(selector) ? host : host.querySelector<HTMLElement>(selector);
  if (!pdf) return false;
  const pages = pdf.querySelector<HTMLElement>('.pdf-page-viewport');
  const scroller = pdf.classList.contains('pdf-document-compact') ? pages : pdf.closest<HTMLElement>('[data-reader-body]');
  if (!scroller || !pages) return false;
  if (mark.documentAnchor) {
    const anchor = mark.documentAnchor;
    if (anchor.sourceKey && pdf.dataset.documentSourceKey && anchor.sourceKey !== pdf.dataset.documentSourceKey) return false;
    if (!validDocumentTextOffset(anchor.text, anchor.offset ?? 0)) return false;
    const page = pdf.querySelector<HTMLElement>(`[data-pdf-page][data-page="${mark.page}"]`);
    if (!page) return false;
    const center = () => {
      const viewport = scroller.getBoundingClientRect(), box = page.getBoundingClientRect();
      const scale = viewport.height / scroller.offsetHeight;
      if (!scale || !box.height) return;
      scroller.scrollTop += (box.top + box.height * (mark.documentAnchor?.y ?? 0) - viewport.top) / scale - scroller.clientHeight * .3;
    };
    if (anchor.offset) {
      const passage = findPdfChapterPassage(page, mark);
      if (passage) { revealHighlight(scroller, passage, true); return true; }
      // Bringing an unmounted page into view starts its existing lazy renderer.
      // The reader retries after text arrives; this coarse move is not success.
      if (!page.querySelector('.tdag-textlayer [data-pdf-source-line]')) center();
      return false;
    }
    center();
    const observer = new ResizeObserver(center);
    observer.observe(page);
    // User gestures outrank late PDF sizing. Feedback owns this short-lived observer.
    const interrupt = () => { observer.disconnect(); cleanup(); };
    const cleanup = () => {
      scroller.removeEventListener('pointerdown', interrupt);
      scroller.removeEventListener('wheel', interrupt);
      scroller.removeEventListener('keydown', interrupt);
    };
    scroller.addEventListener('pointerdown', interrupt, { once: true });
    scroller.addEventListener('wheel', interrupt, { once: true, passive: true });
    scroller.addEventListener('keydown', interrupt, { once: true });
    showDestination(page, false, () => { observer.disconnect(); cleanup(); });
    return true;
  }
  const id = CSS.escape(mark.documentMarkId!);
  const target = pdf.querySelector<HTMLElement>(`[data-pdf-fallback-annotation="${id}"], [data-pdf-annotation="${id}"]`);
  if (!target) return false;
  const page = target.closest<HTMLElement>('[data-pdf-page]');
  if (page) {
    const expected = Math.max(160, Math.min(900, pages.clientWidth - 32));
    if (Math.abs(page.offsetWidth - expected) > 1) return false;
    if (!page.hasAttribute('data-pdf-sized')) {
      centerHighlight(scroller, target);
      const observer = new ResizeObserver(() => {
        if (!page.hasAttribute('data-pdf-sized')) return;
        centerHighlight(scroller, target);
        observer.disconnect();
      });
      observer.observe(page);
      showDestination(target, false, () => observer.disconnect());
      return true;
    }
  }
  revealHighlight(scroller, target);
  return true;
}
