import type { OverviewRulerMark } from './overview-ruler';
import { pdfPageWidth, pdfStackScale } from './material-content-height';
import { markdownLabel } from './ruler-chapters';
import { normalizeOfficePreviewText, officePreviewTextRange } from './office-preview-navigation';
import type { SectionTarget } from './structure/ruler';

const BLOCK = /^(?:P|DIV|BLOCKQUOTE|LI|PRE|TABLE|TR|TD|TH|H[1-6]|BR)$/;
const HTML_BLOCK = /^(?:ARTICLE|ASIDE|SECTION|HEADER|FOOTER|MAIN|NAV|FIGURE|FIGCAPTION|HR|UL|OL|DL|DT|DD|ADDRESS|DETAILS|SUMMARY|CAPTION)$/;
const excludedPassageElements = 'script, style, noscript, button, input, textarea, select, .katex-mathml, [hidden]';

function indexScope(scope: Element, html: boolean, selection?: Range) {
  const pieces: string[] = [];
  const chunks: { node: Text; start: number; end: number }[] = [];
  let length = 0;
  const append = (value: string) => { pieces.push(value); length += value.length; };
  const walk = (node: Node) => {
    // A same-origin document frame has its own Text and Element constructors.
    if (selection && !selection.intersectsNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      const start = length;
      append(text.data.slice(text === selection?.startContainer ? selection.startOffset : 0,
        text === selection?.endContainer ? selection.endOffset : undefined));
      if (!selection && length > start) chunks.push({ node: text, start, end: length });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.matches(excludedPassageElements)) return;
      const display = html && el.ownerDocument.defaultView?.getComputedStyle(el).display;
      if (display === 'none') return;
      const block = html && display
        ? el.tagName === 'BR' || /^(block|list-item|table|table-row|table-cell|flex|grid|flow-root)$/.test(display)
        : BLOCK.test(el.tagName) || (html && HTML_BLOCK.test(el.tagName));
      if (block) append(' ');
      for (const child of node.childNodes) walk(child);
      if (block) append(' ');
    }
  };
  walk(scope);
  const guidanceId = html ? undefined : scope.closest<HTMLElement>('[data-prompt-guidance-turn]')?.dataset.promptGuidanceTurn;
  // Keep only offsets where collapsing whitespace changes the length. A
  // whole-page selection must never become a generated regular expression.
  const gaps: { at: number; removed: number }[] = [];
  let removed = 0;
  const content = pieces.join('').replace(/\s+/g, (space, offset) => {
    if (!selection && space.length > 1) {
      const at = offset - removed;
      removed += space.length - 1;
      gaps.push({ at, removed });
    }
    return ' ';
  });
  return { content, chunks, gaps, guidanceId };
}

/** Use the same block breaks for saving and rendering original pages. Browser
 * selection text can include CSS casing, table tabs and generated list labels. */
export function htmlPassageText(range: Range, element: Element, usePageStyles = true) {
  return indexScope(element, usePageStyles, range).content.trim();
}

/** Index one snapshot of the reading DOM. Each lookup may span inline nodes
 * and blocks within a scope. Occurrences follow the supplied scope order. */
export function indexHighlightedPassages(scopes: Iterable<HTMLElement>, html = false): (text: string, guidanceId?: string) => Iterable<Range> {
  const sections = Array.from(scopes, scope => indexScope(scope, html));
  return function* (text, guidanceId) {
    const needle = text.replace(/\s+/g, ' ').trim();
    if (!needle) return;
    for (const section of sections) {
      if (section.guidanceId !== guidanceId) continue;
      const { content, chunks, gaps } = section;
      let chunk = 0, gap = 0;
      const rawOffset = (offset: number) => {
        while (gap < gaps.length && gaps[gap].at < offset) gap++;
        return offset + (gap ? gaps[gap - 1].removed : 0);
      };
      for (let at = content.indexOf(needle); at >= 0; at = content.indexOf(needle, at + needle.length)) {
        const start = rawOffset(at), end = rawOffset(at + needle.length);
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

export function findHighlightedPassage(scopes: Iterable<HTMLElement>, text: string, occurrence = 0, guidanceId?: string): Range | null {
  for (const range of indexHighlightedPassages(scopes)(text, guidanceId)) {
    if (occurrence-- === 0) return range;
  }
  return null;
}

/** Skip controls and duplicate math between the passage endpoints. */
export function highlightedTextRuns(range: Range) {
  const root = range.commonAncestorContainer;
  const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: { text: Text; from: number; to: number }[] = [];
  for (let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!range.intersectsNode(text) || text.parentElement?.closest(excludedPassageElements)) continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    if (from < to) runs.push({ text, from, to });
  }
  return runs;
}

export function insideCodeBlock(range: Range, element: Element) {
  if (element.closest('pre')) return true;
  if (!element.querySelector('pre')) return false;
  // A drag just past the last line may end in the following paragraph.
  // Ignore whitespace-only endpoints when identifying the selected block.
  const runs = highlightedTextRuns(range).filter(({ text, from, to }) => text.data.slice(from, to).trim());
  const block = runs[0]?.text.parentElement?.closest('pre');
  return !!block && block.contains(runs.at(-1)!.text);
}

/** Move only the local reading viewport. DOM rects use screen pixels, while
 * scrollTop/Left use CSS layout units even on a zoomed canvas. */
export function revealHighlight(scroller: HTMLElement, target: Range | Element): void {
  centerHighlight(scroller, target);
  showDestination(target);
}

function centerHighlight(scroller: HTMLElement, target: Range | Element, stack?: HTMLElement | null) {
  const viewport = scroller.getBoundingClientRect();
  const rect = target instanceof Range
    ? Array.from(target.getClientRects()).find(line => line.width > 0 && line.height > 0)
    : target.getBoundingClientRect();
  if (!rect || !viewport.height || !viewport.width || !scroller.offsetHeight || !scroller.offsetWidth) return;
  const scaleY = (stack && pdfStackScale(stack)) || viewport.height / scroller.offsetHeight;
  const scaleX = viewport.width / scroller.offsetWidth;
  const top = (rect.top - viewport.top) / scaleY - scroller.clientTop;
  const dy = top + rect.height / scaleY / 2 - scroller.clientHeight / 2;
  // The PDF index stores the baseline. Once the printed line spans the
  // center, resolving its text should only add feedback, not move the sheet.
  if (!stack || !(target instanceof Range) || Math.abs(dy) * scaleY > rect.height / 2) scroller.scrollTop += dy;
  // A long code line scrolls inside its block, independently of the answer.
  const pre = target instanceof Range ? target.startContainer.parentElement?.closest('pre') : null;
  const horizontal = pre && pre.scrollWidth > pre.clientWidth ? pre : scroller;
  const bounds = horizontal === scroller ? viewport : horizontal.getBoundingClientRect();
  const left = (rect.left - bounds.left) / scaleX - horizontal.clientLeft;
  if (left < 0 || left + rect.width / scaleX > horizontal.clientWidth) {
    horizontal.scrollLeft += left + rect.width / scaleX / 2 - horizontal.clientWidth / 2;
  }
}

let clearFeedback: (() => void) | undefined;
function showDestination(target: Range | Element, onClear?: () => void) {
  clearFeedback?.();
  let clear: () => void;
  if (target instanceof Range) {
    if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined') return;
    const highlight = new Highlight();
    for (const { text, from, to } of highlightedTextRuns(target)) {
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

/** Resolve a confirmed boundary against raw text or the corresponding Markdown projection. */
export function findSectionRange(scopes: Iterable<HTMLElement>, target: SectionTarget, index?: ReturnType<typeof indexHighlightedPassages>): Range | null {
  const elements = Array.from(scopes);
  const find = index ?? indexHighlightedPassages(elements);
  const plain = (text: string) => markdownLabel(text).replace(/\s+/g, '').trim();
  for (const text of new Set([target.line, markdownLabel(target.line)])) {
    const matches = [...find(text)];
    const range = matches.length === 1 ? matches[0] : matches.find(match => {
      const host = elements.find(el => el.contains(match.startContainer));
      if (!host || (!target.before && !target.after)) return false;
      const before = host.ownerDocument.createRange(), after = host.ownerDocument.createRange();
      before.selectNodeContents(host);
      before.setEnd(match.startContainer, match.startOffset);
      after.selectNodeContents(host);
      after.setStart(match.endContainer, match.endOffset);
      return (!target.before || plain(before.toString().slice(-220)).endsWith(plain(target.before)))
        && (!target.after || plain(after.toString().slice(0, 220)).startsWith(plain(target.after)));
    });
    if (!range) continue;
    if (!target.offset) return range;
    const prefix = target.line.slice(0, target.offset);
    let offset = normalizeOfficePreviewText(target.line === text ? prefix : markdownLabel(prefix)).length;
    for (const { text: node, from, to } of highlightedTextRuns(range)) {
      let pos = from;
      for (const char of node.data.slice(from, to)) {
        const size = normalizeOfficePreviewText(char).length;
        if (size > offset) {
          range.setStart(node, pos);
          return range;
        }
        offset -= size;
        pos += char.length;
      }
    }
  }
  return null;
}

/** A distant page has an estimated height until scrolling brings it into view.
 * Center its mark again when the reader measures the actual page. */
export function revealMountedPdfHighlight(host: HTMLElement, mark: OverviewRulerMark): boolean {
  if (!mark.attachmentId || !mark.page) return false;
  const idSelector = CSS.escape(mark.attachmentId);
  const selector = `[data-pdf-document="${idSelector}"], [data-office-preview="${idSelector}"] [data-pdf-document]`;
  const pdf = host.matches(selector) ? host : host.querySelector<HTMLElement>(selector);
  if (!pdf) return false;
  const pages = pdf.querySelector<HTMLElement>('.pdf-page-viewport');
  const scroller = pdf.classList.contains('pdf-document-compact') ? pages : pdf.closest<HTMLElement>('[data-reader-body]');
  if (!scroller || !pages) return false;
  const stack = pages.querySelector<HTMLElement>('.pdf-document-pages');
  const centerPagePoint = (sheet: HTMLElement, y: number) => {
    const bounds = sheet.getBoundingClientRect(), pane = scroller.getBoundingClientRect();
    const scale = pdfStackScale(stack) || pane.height / scroller.offsetHeight;
    if (!scale || !bounds.height) return false;
    const dy = (bounds.top + bounds.height * y - pane.top) / scale - scroller.clientHeight / 2;
    if (Math.abs(dy) >= 1) scroller.scrollTop += dy;
    return true;
  };
  if (mark.section || mark.previewAnchor) {
    const page = pdf.querySelector<HTMLElement>(`[data-pdf-page][data-page="${mark.page}"]`);
    if (!page) return false;
    const section = mark.section;
    const count = stack?.childElementCount ?? 1;
    const y = mark.previewAnchor ? mark.previewAnchor.fraction * count - (mark.page - 1) : section?.y ?? 0;
    const printedRange = () => {
      const layer = page.querySelector<HTMLElement>('.tdag-textlayer');
      if (!layer) return null;
      if (!section) return findHighlightedPassage([layer], mark.text.slice(0, mark.previewAnchor?.firstPageLength), mark.occurrence);
      const text = normalizeOfficePreviewText(section.line.slice(section.offset));
      const all = normalizeOfficePreviewText(layer.textContent ?? '');
      if (!text || all.indexOf(text) !== all.lastIndexOf(text)) return null;
      return officePreviewTextRange(layer, { text, occurrence: 0 });
    };
    const painted = () => {
      const range = printedRange();
      if (!range) return false;
      centerHighlight(scroller, range, stack);
      showDestination(range);
      return true;
    };
    if (painted()) return true;
    if (!centerPagePoint(page, y)) return false;
    let requested = scroller.scrollTop;
    const render = new MutationObserver(changes => {
      if (scroller.scrollTop !== requested) return cancel();
      if (painted()) return;
      if (changes.some(change => change.type === 'attributes' && change.target === page)) {
        centerPagePoint(page, y);
        requested = scroller.scrollTop;
      }
    });
    // On the canvas the overview is a sibling of the scrollport. Both can
    // supersede this jump while the page is still rendering.
    const surface = scroller.contains(pdf) ? scroller : pdf;
    const cancel = () => {
      render.disconnect();
      surface.removeEventListener('wheel', cancel);
      surface.removeEventListener('pointerdown', cancel);
    };
    render.observe(page, { subtree: true, childList: true, attributeFilter: ['data-pdf-sized'] });
    surface.addEventListener('wheel', cancel, { passive: true });
    surface.addEventListener('pointerdown', cancel);
    showDestination(page, cancel);
    return true;
  }
  if (!mark.documentMarkId) return false;
  const id = CSS.escape(mark.pdfAnchorId ?? mark.documentMarkId);
  const inkSelector = `[data-pdf-annotation="${id}"]`;
  const target = pdf.querySelector<HTMLElement>(`[data-pdf-fallback-annotation="${CSS.escape(mark.documentMarkId)}"], ${inkSelector}`);
  if (!target) {
    // A distant, densely annotated page has no ink DOM until it enters the page window.
    const sheet = pdf.querySelector<HTMLElement>(`[data-pdf-page][data-page="${mark.page}"]`);
    if (!sheet || !mark.pdfRect) return false;
    const [, y, , h] = mark.pdfRect;
    if (!centerPagePoint(sheet, y + h / 2)) return false;
    const requested = scroller.scrollTop;
    const observer = new MutationObserver(() => {
      if (!sheet.querySelector(inkSelector)) return;
      observer.disconnect();
      if (scroller.scrollTop === requested) revealMountedPdfHighlight(host, mark);
    });
    observer.observe(sheet, { childList: true, subtree: true });
    showDestination(sheet, () => observer.disconnect());
    return true;
  }
  const page = target.closest<HTMLElement>('[data-pdf-page]');
  if (page) {
    const zoom = Number(page.closest<HTMLElement>('[data-pdf-zoom]')?.dataset.pdfZoom ?? 100);
    const expected = pdfPageWidth(pages.clientWidth + scroller.offsetWidth - scroller.clientWidth) * zoom / 100;
    if (Math.abs(page.offsetWidth - expected) > 1) return false;
    if (!page.hasAttribute('data-pdf-sized')) {
      centerHighlight(scroller, target, stack);
      const requested = scroller.scrollTop;
      // A measured sheet may have the exact placeholder size. Finish on
      // measurement itself, before an unrelated rail resize or a new gesture.
      const observer = new MutationObserver(() => {
        observer.disconnect();
        if (target.isConnected && scroller.scrollTop === requested) centerHighlight(scroller, target, stack);
      });
      observer.observe(page, { attributes: true, attributeFilter: ['data-pdf-sized'] });
      showDestination(target, () => observer.disconnect());
      return true;
    }
  }
  centerHighlight(scroller, target, stack);
  showDestination(target);
  return true;
}
